import * as Array from "effect/Array"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Predicate from "effect/Predicate"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as String from "effect/String"
import * as HttpApiClient from "effect/http-api/HttpApiClient"
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"

import { stateDirectory } from "@efftui/app/state-directory.ts"
import { Port } from "@efftui/config/Port.ts"

import * as Api from "./Api.ts"
import { Username } from "./auth.ts"
import { acquireStartLock, Pid } from "./lock.ts"

export { Pid } from "./lock.ts"

export type SessionRecord = typeof SessionRecord.Type

/**
 * Everything a reader needs to reach a session, at `$XDG_STATE_HOME/efftui/sessions/<port>.json` (mode 0600), keyed by
 * the DevTools `port`. `log` is the absolute path of the session's log file.
 */
export const SessionRecord = Schema.Struct({
  id: Api.InstanceId,
  version: Schema.String,
  pid: Pid,
  cwd: Schema.String,
  port: Port,
  apiUrl: Schema.String,
  devtoolsUrl: Schema.String,
  password: Schema.RedactedFromValue(Schema.String),
  log: Schema.String,
})

const RecordJson = Schema.fromJsonString(SessionRecord)

const encodeRecord = Schema.encodeEffect(RecordJson)

const decodeRecord = Schema.decodeUnknownOption(RecordJson)

const AbandonedAfter = Duration.seconds(1)

const sessionsDirectory = (path: Path.Path) => stateDirectory(path, "sessions")

export const isAlive = (pid: Pid) =>
  Effect.try({
    try: () => process.kill(pid, 0),
    catch: (error) => Predicate.hasProperty(error, "code") && error.code === "EPERM",
  }).pipe(Effect.match({ onSuccess: () => true, onFailure: (existsForAnotherUser) => existsForAnotherUser }))

const readRecord = (fs: FileSystem.FileSystem, file: string) =>
  fs.readFileString(file).pipe(
    Effect.map(decodeRecord),
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(Option.none<SessionRecord>())),
  )

/** Whether `found` is the record of the session `session` names: the same id, pid and API URL. */
export const namesSession =
  (session: Pick<SessionRecord, "id" | "pid" | "apiUrl">) =>
  (found: SessionRecord): boolean =>
    found.id === session.id && found.pid === session.pid && found.apiUrl === session.apiUrl

/** The record published for the DevTools `port`, when one is there and reads as a record. */
export const readSessionRecord = Effect.fn("SessionRecord.read")(function* (port: number) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* sessionsDirectory(path)

  return yield* readRecord(fs, path.join(directory, `${port}.json`))
})

/** `readSessionRecord`, with `None` for a record that cannot be read; the cause goes to the debug log. */
export const recordIfReadable = (port: number) =>
  readSessionRecord(port).pipe(
    Effect.tapError((error) =>
      Effect.logDebug("Session record not readable", error).pipe(Effect.annotateLogs({ port })),
    ),
    Effect.orElseSucceed(() => Option.none<SessionRecord>()),
  )

/** How long one identity probe of a session record waits for `GET /api/info` (default 2 s). */
export const ProbeTimeout = Context.Reference<Duration.Duration>("efftui/server/ProbeTimeout", {
  defaultValue: () => Duration.seconds(2),
})

/**
 * What the API a record names said. `Answers`: `GET /api/info`, ready or not, carried the record's id and pid.
 * `TimedOut`: nothing within `ProbeTimeout`. `Silent`: it refused, rejected the password, or is another session.
 */
export type SessionProbe = Data.TaggedEnum<{
  Answers: { readonly info: Api.SessionInfo }
  TimedOut: {}
  Silent: {}
}>

export const SessionProbe = Data.taggedEnum<SessionProbe>()

/** Asks the session `record` names who it is, with the record's password. */
export const probeSession = Effect.fn("SessionRecord.probe")(
  function* (record: SessionRecord) {
    const timeout = yield* ProbeTimeout
    const client = yield* HttpApiClient.make(Api.Api, { baseUrl: record.apiUrl })

    return yield* client.session.info().pipe(
      Effect.catchTags({ SessionNotReady: (notReady) => Effect.succeed(notReady.info) }),
      Effect.map((info) =>
        info.id === record.id && info.pid === record.pid ? SessionProbe.Answers({ info }) : SessionProbe.Silent(),
      ),
      Effect.timeoutOrElse({ duration: timeout, orElse: () => Effect.succeed(SessionProbe.TimedOut()) }),
    )
  },
  (effect, record) =>
    effect.pipe(
      Effect.provide([
        HttpApiMiddleware.layerClient(Api.Authorization, (outgoing) =>
          outgoing.next(HttpClientRequest.basicAuth(outgoing.request, Username, Redacted.value(record.password))),
        ),
        FetchHttpClient.layer,
      ]),
      Effect.orElseSucceed(() => SessionProbe.Silent()),
    ),
)

/** Whether the session `holder` names answers as itself, including a stopped or failed ingest. */
export const answersAs = (holder: SessionRecord) => probeSession(holder).pipe(Effect.map(SessionProbe.$is("Answers")))

const isAbandoned = (info: FileSystem.File.Info) =>
  Effect.map(DateTime.now, (now) =>
    Option.match(info.mtime, {
      onNone: () => true,
      onSome: (mtime) =>
        DateTime.fromDateUnsafe(mtime).pipe(DateTime.distance(now), Duration.isGreaterThan(AbandonedAfter)),
    }),
  )

/**
 * Publishes `record` for as long as the caller's scope lasts, and removes it when the scope closes if it still names
 * this process (id, pid and API URL). The authenticated identity probe and the write happen under the start lock
 * (`acquireStartLock`). An answering session is left alone: nothing is published and a warning names the holder. Any
 * other failure to publish is logged; the session keeps running without a record.
 */
export const published = Effect.fn("SessionRecord.publish")(
  function* (record: SessionRecord) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* sessionsDirectory(path)
    const file = path.join(directory, `${record.port}.json`)

    const isLeftover = Predicate.and(String.startsWith(`${record.port}.json.`), String.endsWith(".tmp"))

    const sweepLeftovers = Effect.gen(function* () {
      const leftovers = yield* fs.readDirectory(directory).pipe(Effect.map(Array.filter(isLeftover)))

      yield* Effect.forEach(
        leftovers,
        (name) => {
          const leftover = path.join(directory, name)

          const abandoned = fs.stat(leftover).pipe(Effect.flatMap(isAbandoned))

          return fs.remove(leftover).pipe(
            Effect.when(abandoned),
            Effect.catchReason("PlatformError", "NotFound", () => Effect.void),
          )
        },
        { concurrency: 1, discard: true },
      )
    })

    const write = Effect.gen(function* () {
      const temporary = `${file}.${record.id}.tmp`
      const encoded = yield* encodeRecord(record)

      yield* fs.writeFileString(temporary, encoded, { mode: 0o600 }).pipe(
        Effect.andThen(fs.chmod(temporary, 0o600)),
        Effect.andThen(fs.rename(temporary, file)),
        Effect.onError(() => fs.remove(temporary, { force: true }).pipe(Effect.ignore)),
      )
      yield* Effect.logInfo("Session record written").pipe(
        Effect.annotateLogs({ file, port: record.port, pid: record.pid, id: record.id, apiUrl: record.apiUrl }),
      )

      return true
    })

    const publishUnlessHeld = Effect.gen(function* () {
      const maybeRecord = yield* readRecord(fs, file)
      const maybeHolder = Option.filter(maybeRecord, Predicate.not(namesSession(record)))

      const held = yield* Option.match(maybeHolder, {
        onNone: () => Effect.succeed(false),
        onSome: answersAs,
      })

      if (held) {
        yield* Effect.logWarning("Another efftui session holds this port; running without a session record").pipe(
          Effect.annotateLogs({
            file,
            port: record.port,
            holderPid: maybeHolder.pipe(
              Option.map((found) => found.pid),
              Option.getOrUndefined,
            ),
            holderApiUrl: maybeHolder.pipe(
              Option.map((found) => found.apiUrl),
              Option.getOrUndefined,
            ),
          }),
        )

        return false
      }

      return yield* write
    })

    const remove = Effect.gen(function* () {
      const maybeRecord = yield* readRecord(fs, file)

      if (!Option.exists(maybeRecord, namesSession(record))) {
        return yield* Effect.logWarning("Session record replaced by another process; left in place").pipe(
          Effect.annotateLogs({ file, port: record.port, id: record.id }),
        )
      }

      yield* fs.remove(file)
      yield* Effect.logInfo("Session record removed").pipe(
        Effect.annotateLogs({ file, port: record.port, pid: record.pid, id: record.id }),
      )
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Session record not removed", error).pipe(Effect.annotateLogs({ file, port: record.port })),
      ),
    )

    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 })

    const scope = yield* Effect.scope

    return yield* acquireStartLock(record.port).pipe(
      Effect.andThen(sweepLeftovers),
      Effect.andThen(
        Effect.acquireRelease(publishUnlessHeld, (written) => (written ? remove : Effect.void)).pipe(
          Scope.provide(scope),
        ),
      ),
      Effect.scoped,
    )
  },
  (effect, record) =>
    effect.pipe(
      Effect.catch((error) =>
        Effect.logWarning("Session record not published", error).pipe(
          Effect.annotateLogs({ port: record.port }),
          Effect.as(false),
        ),
      ),
    ),
)
