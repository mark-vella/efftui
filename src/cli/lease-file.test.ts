import { expect } from "bun:test"
import * as Array from "effect/Array"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import { LeaseToken } from "@efftui/debugger/domain.ts"
import { InstanceId } from "@efftui/server/Api.ts"
import { Pid, SessionRecord } from "@efftui/server/record.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import * as LeaseFile from "./lease-file.ts"

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer))

const consumer = { kind: "agent", name: "writer" } as const

const LeaseRecord = Schema.fromJsonString(
  Schema.Struct({
    instanceId: Schema.String,
    consumer: Schema.Struct({ kind: Schema.String, name: Schema.String }),
    leaseToken: Schema.String,
  }),
)

it.live(
  "overlapping process saves and old-token cleanup preserve complete 0600 token records",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "efftui-leases-" })
      const stateHome = path.join(home, "state")
      const root = path.join(stateHome, "efftui", "leases")

      const record = SessionRecord.make({
        id: InstanceId.make("instance"),
        version: "0.0.0",
        pid: Pid.make(process.pid),
        cwd: home,
        port: 34_437,
        apiUrl: "http://127.0.0.1:1",
        devtoolsUrl: "ws://localhost:34437",
        password: Redacted.make("unused"),
        log: "unused",
      })

      const encoded = yield* Function.pipe(record, Schema.encodeEffect(Schema.fromJsonString(SessionRecord)))
      const config = ConfigProvider.layer(ConfigProvider.fromUnknown({ XDG_STATE_HOME: stateHome }))

      yield* LeaseFile.storeLease(record, consumer, LeaseToken.make("old")).pipe(Effect.provide(config))

      const outcomes = yield* Effect.forEach(
        Array.range(0, 11),
        Effect.fnUntraced(function* (index) {
          const handle = yield* spawner.spawn(
            ChildProcess.make(process.execPath, [path.join(import.meta.dirname, "fixtures", "lease-writer.ts")], {
              stdin: "ignore",
              forceKillAfter: "5 seconds",
              env: {
                HOME: home,
                XDG_CONFIG_HOME: path.join(home, "config"),
                XDG_STATE_HOME: stateHome,
                EFFTUI_TEST_RECORD: encoded,
                EFFTUI_TEST_PREFIX: `writer-${index}`,
                EFFTUI_TEST_MODE: index < 8 ? "write" : "cleanup",
              },
            }),
          )

          const printed = yield* Effect.all(
            {
              stdout: handle.stdout.pipe(
                Stream.decodeText(),
                Stream.splitLines,
                Stream.tap(() =>
                  index < 8
                    ? LeaseFile.storedLease(record, consumer).pipe(
                        Effect.provide(config),
                        Effect.tap((maybeToken) => {
                          expect(Option.isSome(maybeToken)).toBe(true)

                          return Effect.void
                        }),
                      )
                    : Effect.void,
                ),
                Stream.runCollect,
              ),
              stderr: handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
            },
            { concurrency: "unbounded" },
          )

          const exitCode = yield* handle.exitCode

          return { ...printed, exitCode }
        }),
        { concurrency: "unbounded" },
      )

      for (const outcome of outcomes) {
        expect(outcome.exitCode).toBe(ChildProcessSpawner.ExitCode(0))
        expect(outcome.stderr).toBe("")
        expect(outcome.stdout).toHaveLength(40)
      }

      const names = yield* fs.glob("**/*.json", { root })
      expect(names).toHaveLength(320)

      for (const name of names) {
        const file = path.join(root, name)
        const kept = yield* fs.readFileString(file).pipe(Effect.flatMap(Schema.decodeEffect(LeaseRecord)))

        expect(kept.instanceId).toBe("instance")
        expect(kept.consumer).toEqual(consumer)
        expect(kept.leaseToken).toMatch(/^writer-[0-7]-[0-9]+$/)
        const stat = yield* fs.stat(file)
        expect(stat.mode & 0o777).toBe(0o600)
      }
    }),
  30_000,
)

it.live("retiring an old token preserves newer tokens and another consumer, and repeated saves never overwrite", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "efftui-lease-ownership-" })

    const record = SessionRecord.make({
      id: InstanceId.make("instance"),
      version: "0.0.0",
      pid: Pid.make(process.pid),
      cwd: home,
      port: 34_437,
      apiUrl: "http://127.0.0.1:1",
      devtoolsUrl: "ws://localhost:34437",
      password: Redacted.make("unused"),
      log: "unused",
    })

    const beta = { kind: "agent", name: "beta" } as const
    const old = LeaseToken.make("old")
    const fresh = LeaseToken.make("fresh")
    const root = path.join(home, "efftui", "leases")

    yield* Effect.gen(function* () {
      yield* LeaseFile.storeLease(record, consumer, old)
      yield* LeaseFile.storeLease(record, beta, fresh)

      const beforeNames = yield* fs.glob("**/*.json", { root })

      const before = yield* Effect.forEach(beforeNames, (name) => fs.readFileString(path.join(root, name)), {
        concurrency: 1,
      })

      yield* LeaseFile.storeLease(record, beta, fresh)
      const afterNames = yield* fs.glob("**/*.json", { root })

      const after = yield* Effect.forEach(afterNames, (name) => fs.readFileString(path.join(root, name)), {
        concurrency: 1,
      })

      expect(after).toEqual(before)

      yield* LeaseFile.forgetLease(record, consumer, old)
      yield* LeaseFile.sweepLeases(record)
      const maybeBetaLease = yield* LeaseFile.storedLease(record, beta)
      expect(maybeBetaLease).toEqual(Option.some(fresh))
      const maybeWriterLease = yield* LeaseFile.storedLease(record, consumer)
      expect(maybeWriterLease).toEqual(Option.none())
    }).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ XDG_STATE_HOME: home }))))
  }),
)
