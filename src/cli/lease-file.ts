import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Path from "effect/Path"
import * as Schema from "effect/Schema"
import * as String from "effect/String"
import * as Digest from "effect/crypto/Digest"
import * as Hex from "effect/encoding/Hex"

import { stateDirectory } from "@efftui/app/state-directory.ts"
import { Port } from "@efftui/config/Port.ts"
import * as DebuggerDomain from "@efftui/debugger/domain.ts"
import { InstanceId } from "@efftui/server/Api.ts"
import { readSessionRecord } from "@efftui/server/record.ts"
import type { SessionRecord } from "@efftui/server/record.ts"

import { LeaseFileFailed } from "./errors.ts"

const LeaseFile = Schema.fromJsonString(
  Schema.Struct({
    instanceId: InstanceId,
    port: Port,
    consumer: DebuggerDomain.Consumer,
    leaseToken: DebuggerDomain.LeaseToken,
    savedAt: Schema.DateTimeUtcFromString,
  }),
)

const decodeLeaseFile = Schema.decodeUnknownOption(LeaseFile)

const encodeLeaseFile = Schema.encodeEffect(LeaseFile)

const leasesDirectory = Effect.gen(function* () {
  const path = yield* Path.Path

  return yield* stateDirectory(path, "leases")
})

const failsAs =
  (operation: LeaseFileFailed["operation"]) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.tapError((error) =>
        Effect.logDebug("A lease file operation failed", error).pipe(
          Effect.annotateLogs({ "lease.operation": operation }),
        ),
      ),
      Effect.mapError(() => LeaseFileFailed.make({ operation })),
    )

const consumerDirectory = Effect.fnUntraced(function* (record: SessionRecord, consumer: DebuggerDomain.Consumer) {
  const path = yield* Path.Path
  const directory = yield* leasesDirectory

  return path.join(directory, record.id, Hex.encode(DebuggerDomain.consumerLabel(consumer)))
})

const tokenFile = Effect.fnUntraced(function* (
  record: SessionRecord,
  consumer: DebuggerDomain.Consumer,
  token: DebuggerDomain.LeaseToken,
) {
  const path = yield* Path.Path
  const crypto = yield* Digest.Digest
  const directory = yield* consumerDirectory(record, consumer)
  const digest = yield* crypto.digest(Digest.sha256, new TextEncoder().encode(token))

  return path.join(directory, `${Hex.encode(digest)}.json`)
})

const readLeaseFile = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem

  return yield* fs.readFileString(file).pipe(
    Effect.map(decodeLeaseFile),
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
  )
})

const namesIn = Effect.fnUntraced(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem

  return yield* fs
    .readDirectory(directory)
    .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed<ReadonlyArray<string>>([])))
})

const recordsIn = Effect.fnUntraced(function* (directory: string) {
  const path = yield* Path.Path
  const names = yield* namesIn(directory)

  const records = yield* Effect.forEach(
    Array.filter(names, String.endsWith(".json")),
    (name) => readLeaseFile(path.join(directory, name)),
    { concurrency: 1 },
  )

  return Array.getSomes(records)
})

/** The newest token `consumer` keeps for `record`'s instance, if it keeps one. */
export const storedLease = Effect.fn("LeaseFile.read")(function* (
  record: SessionRecord,
  consumer: DebuggerDomain.Consumer,
) {
  const directory = yield* consumerDirectory(record, consumer)
  const records = yield* recordsIn(directory)

  const matching = Array.filter(
    records,
    (lease) =>
      lease.instanceId === record.id &&
      lease.port === record.port &&
      DebuggerDomain.consumerLabel(lease.consumer) === DebuggerDomain.consumerLabel(consumer),
  )

  const newest = Array.sort(
    matching,
    Order.mapInput(DateTime.Order, (lease: typeof LeaseFile.Type) => lease.savedAt),
  )

  return Function.pipe(
    newest,
    Array.last,
    Option.map((lease) => lease.leaseToken),
  )
}, failsAs("read"))

/** Publishes one immutable 0600 record for `consumer` and `leaseToken`, leaving other tokens untouched. */
export const storeLease = Effect.fn("LeaseFile.write")(function* (
  record: SessionRecord,
  consumer: DebuggerDomain.Consumer,
  leaseToken: DebuggerDomain.LeaseToken,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* consumerDirectory(record, consumer)
  const file = yield* tokenFile(record, consumer, leaseToken)
  const savedAt = yield* DateTime.now

  const encoded = yield* encodeLeaseFile({
    instanceId: record.id,
    port: record.port,
    consumer,
    leaseToken,
    savedAt,
  }).pipe(Effect.orDie)

  yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 })
  yield* Effect.gen(function* () {
    const temporaryDirectory = yield* fs.makeTempDirectoryScoped({ directory, prefix: ".save-" })
    const temporary = path.join(temporaryDirectory, "lease")

    yield* fs.writeFileString(temporary, encoded, { flag: "wx", mode: 0o600 })
    yield* fs.link(temporary, file).pipe(Effect.catchReason("PlatformError", "AlreadyExists", () => Effect.void))
  }).pipe(Effect.scoped)
}, failsAs("write"))

/** Retires exactly the token the caller held, without removing any replacement or another consumer's token. */
export const forgetLease = Effect.fn("LeaseFile.remove")(function* (
  record: SessionRecord,
  consumer: DebuggerDomain.Consumer,
  leaseToken: DebuggerDomain.LeaseToken,
) {
  const fs = yield* FileSystem.FileSystem
  const file = yield* tokenFile(record, consumer, leaseToken)

  yield* fs.remove(file, { force: true })
}, failsAs("remove"))

/** Removes instance directories whose session record is gone or has been replaced, keeping the resolved instance. */
export const sweepLeases = Effect.fn("LeaseFile.sweep")(function* (live: SessionRecord) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* leasesDirectory
  const names = yield* namesIn(directory)

  yield* Effect.forEach(
    names,
    Effect.fnUntraced(function* (instanceId) {
      if (instanceId === live.id) {
        return
      }

      const instance = path.join(directory, instanceId)

      const stat = yield* fs
        .stat(instance)
        .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.undefined))

      if (stat === undefined) {
        return
      }

      if (stat.type !== "Directory") {
        yield* fs.remove(instance, { force: true })

        return
      }

      const consumers = yield* namesIn(instance)

      const records = yield* Effect.forEach(consumers, (consumer) => recordsIn(path.join(instance, consumer)), {
        concurrency: 1,
      })

      const stored = Function.pipe(records, Array.flatten, Array.head, Option.getOrUndefined)

      if (stored === undefined) {
        return
      }

      const maybeOwner = yield* readSessionRecord(stored.port)

      if (!Option.exists(maybeOwner, (owner) => owner.id === instanceId)) {
        yield* fs.remove(instance, { force: true, recursive: true })
      }
    }),
    { concurrency: 1, discard: true },
  )
}, failsAs("sweep"))
