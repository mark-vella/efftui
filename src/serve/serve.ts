import * as Config from "effect/Config"
import * as Console from "effect/Console"
import * as Data from "effect/Data"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as HashMap from "effect/HashMap"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Schedule from "effect/Schedule"

import { BunCrypto, BunFileSystem, BunPath } from "@effect/platform-bun"
import { stateDirectory } from "@efftui/app/state-directory.ts"
import { SessionConfig, sessionConfigLayer } from "@efftui/config/SessionConfig.ts"
import { DebugAuthority } from "@efftui/debugger/DebugAuthority.ts"
import { SessionEndpoint } from "@efftui/server/SessionEndpoint.ts"
import * as SessionServer from "@efftui/server/SessionServer.ts"
import { answersAs, namesSession, readSessionRecord } from "@efftui/server/record.ts"
import type { SessionRecord } from "@efftui/server/record.ts"
import { SessionStopFailed, StopOutcome, writeStopOutcome } from "@efftui/server/stop-outcome.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { serveConsumer } from "@efftui/session/consumer.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"

import { IncumbentUnresponsive, SessionNotPublished, StopFailed } from "./error.ts"
import { configuredReferences, sessionServices } from "./session.ts"

const RecordWatchdogInterval = Duration.seconds(5)

const IncumbentWait = Duration.seconds(15)

const IncumbentPoll = Duration.millis(100)

const serveLogFile = (path: Path.Path) =>
  stateDirectory(path, "log").pipe(Config.map((directory) => path.join(directory, "serve.log")))

const serveLog = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = yield* serveLogFile(path)

  yield* fs.makeDirectory(path.dirname(file), { recursive: true })

  return yield* Logger.toFile(Logger.formatLogFmt, file)
})

const logsInServeLog = Logger.layer([serveLog, Logger.tracerLogger])

const sessionConfigOn = (port: Option.Option<number>) =>
  Layer.effect(
    SessionConfig,
    SessionConfig.useSync((config) =>
      Option.match(port, {
        onNone: () => config,
        onSome: (chosen) =>
          SessionConfig.of({
            ...config,
            settings: { ...config.settings, server: { ...config.settings.server, port: chosen } },
          }),
      }),
    ),
  ).pipe(Layer.provide(sessionConfigLayer))

const serveLayer = (port: Option.Option<number>) =>
  SessionServer.layer(serveLogFile).pipe(
    Layer.provideMerge(sessionServices),
    Layer.provideMerge(configuredReferences),
    Layer.provideMerge(sessionConfigOn(port)),
    Layer.provideMerge(logsInServeLog),
    Layer.provideMerge([BunFileSystem.layer, BunPath.layer, BunCrypto.layer]),
  )

type Role = Data.TaggedEnum<{ Owner: {}; Guest: { readonly holder: SessionRecord } }>

const Role = Data.taggedEnum<Role>()

const answeringHolder = (port: number) =>
  readSessionRecord(port).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(Option.none<SessionRecord>()),
        onSome: (holder) => Effect.map(answersAs(holder), (answers) => (answers ? Option.some(holder) : Option.none())),
      }),
    ),
    Effect.orElseSucceed(() => Option.none<SessionRecord>()),
  )

const recognizeIncumbent = Effect.fn("Serve.recognizeIncumbent")(function* (port: number) {
  const found = yield* answeringHolder(port).pipe(
    Effect.repeat({ schedule: Schedule.spaced(IncumbentPoll), until: Option.isSome }),
    Effect.timeoutOption(IncumbentWait),
  )

  return Option.flatten(found)
})

const roleOf = Effect.fn("Serve.role")(function* (session: SessionEndpoint["Service"]) {
  if (session.published) {
    return Role.Owner()
  }

  const path = yield* Path.Path
  const found = yield* readSessionRecord(session.port).pipe(Effect.orElseSucceed(() => Option.none<SessionRecord>()))

  if (Option.isNone(found)) {
    const log = yield* serveLogFile(path)

    return yield* SessionNotPublished.make({ port: session.port, log })
  }

  const holder = found.value
  const incumbent = yield* recognizeIncumbent(session.port)

  return yield* Option.match(incumbent, {
    onSome: (answering) => Effect.succeed(Role.Guest({ holder: answering })),
    onNone: () =>
      Effect.fail(
        IncumbentUnresponsive.make({ port: session.port, holderPid: holder.pid, holderApiUrl: holder.apiUrl }),
      ),
  })
})

const recordLost = Effect.fn("Serve.watchRecord")(function* (session: SessionEndpoint["Service"]) {
  const found = yield* readSessionRecord(session.port).pipe(
    Effect.orElseSucceed(() => Option.none<SessionRecord>()),
    Effect.delay(RecordWatchdogInterval),
    Effect.repeat({ while: Option.exists(namesSession(session)) }),
  )

  yield* Effect.logWarning(
    "efftui serve is stopping because its session record could not be read or no longer names this session",
  ).pipe(
    Effect.annotateLogs({
      port: session.port,
      id: session.id,
      observedId: found.pipe(
        Option.map((record) => record.id),
        Option.getOrNull,
      ),
      observedPid: found.pipe(
        Option.map((record) => record.pid),
        Option.getOrNull,
      ),
    }),
  )
})

const exportOnStop = Effect.gen(function* () {
  const store = yield* SpanStore
  const writes = yield* SessionWrites
  const tree = yield* store.tree

  if (HashMap.isEmpty(tree.nodes)) {
    return yield* Effect.logInfo("Stopped with no spans; nothing exported")
  }

  yield* writes.exportSession(serveConsumer).pipe(
    Effect.catchTags({
      "Session.RequestFailed": Effect.die,
      "SessionExport.ExportFailed": ({ kind, reason }) =>
        Effect.fail(StopFailed.make({ kind, reason })).pipe(
          Effect.tapError((error) => Console.error(`Serve.StopFailed: ${error.message}`)),
        ),
    }),
  )
})

const collect = Effect.fnUntraced(
  function* (session: SessionEndpoint["Service"], agentControl: boolean) {
    const authority = yield* DebugAuthority
    const writes = yield* SessionWrites

    if (agentControl) {
      yield* authority.setAgentControl({ enabled: true, by: serveConsumer })
    }

    yield* writes.startServer(serveConsumer).pipe(Effect.ignore)
    yield* recordLost(session)
  },
  Effect.onInterrupt(() => Effect.logInfo("Stopping on a signal")),
  (effect, session) =>
    effect.pipe(
      Effect.onExit(() =>
        exportOnStop.pipe(
          Effect.matchEffect({
            onSuccess: () =>
              writeStopOutcome(
                session,
                StopOutcome.cases.Completed.make({ port: session.port, id: session.id, pid: session.pid }),
              ),
            onFailure: (failure) =>
              writeStopOutcome(
                session,
                StopOutcome.cases.Failed.make({
                  port: session.port,
                  id: session.id,
                  pid: session.pid,
                  failure: SessionStopFailed.make({
                    port: session.port,
                    id: session.id,
                    pid: session.pid,
                    kind: failure.kind,
                    reason: failure.reason,
                  }),
                }),
              ).pipe(Effect.andThen(Effect.fail(failure))),
          }),
        ),
      ),
    ),
)

const run = Effect.fn("Serve.run")(function* (agentControl: boolean) {
  const session = yield* SessionEndpoint
  const role = yield* roleOf(session)

  return yield* Role.$match(role, {
    Guest: ({ holder }) =>
      Effect.logInfo("Another efftui session serves this port; exiting as its guest").pipe(
        Effect.annotateLogs({ port: session.port, holderPid: holder.pid, holderApiUrl: holder.apiUrl }),
      ),
    Owner: () => collect(session, agentControl),
  })
})

export type ServeOptions = {
  readonly port: Option.Option<number>
  readonly agentControl: boolean
}

/**
 * Runs a session with no terminal until a stop signal, or until its session record is removed or names another
 * process. It serves the session API, publishes the record, starts the DevTools listener on the configured port (or
 * `port`) and no other, and logs to `serve.log`. A port another live process holds leaves it up with ingest `Failed`.
 * When the port's record names another efftui session that answers as itself, it publishes nothing and returns at once.
 * On stop it writes one export when it holds spans; the debugger detaches and the record is removed as the session
 * closes.
 *
 * The layer is provided here because this is the serve command's whole program, built from its `--port` flag.
 */
export const serve = ({ port, agentControl }: ServeOptions) => run(agentControl).pipe(Effect.provide(serveLayer(port)))
