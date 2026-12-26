import * as Cause from "effect/Cause"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Console from "effect/Console"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as FileSystem from "effect/FileSystem"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Ref from "effect/Ref"
import * as Runtime from "effect/Runtime"
import * as Schema from "effect/Schema"
import * as Command from "effect/cli/Command"
import * as Flag from "effect/cli/Flag"

import { BunCrypto, BunRuntime, BunServices } from "@effect/platform-bun"
import { sessionFlags, agentCommands } from "@efftui/cli/commands.ts"
import { eventsCommand } from "@efftui/cli/events/command.ts"
import { targetPort } from "@efftui/cli/resolve.ts"
import type { SessionTarget } from "@efftui/cli/resolve.ts"
import { sessionConfigLayer } from "@efftui/config/SessionConfig.ts"
import type { RemoteEndpoint } from "@efftui/remote/RemoteSession.ts"
import { ensureSession, liveSession } from "@efftui/server/ensure.ts"
import { acquireStartLock } from "@efftui/server/lock.ts"
import { readSessionRecord } from "@efftui/server/record.ts"
import type { SessionRecord } from "@efftui/server/record.ts"
import { SessionNotAdopted } from "@efftui/session/error.ts"
import { isWithin } from "@efftui/session/path.ts"

import packageJson from "#package.json" with { type: "json" }

const config = { version: packageJson.version }

const signalTeardown = Context.Reference<Ref.Ref<Runtime.Teardown>>("efftui/cli/SignalTeardown", {
  defaultValue: () => Ref.makeUnsafe(Runtime.defaultTeardown),
})

export class RendererUnavailable extends Schema.TaggedError<RendererUnavailable, { readonly brand: unique symbol }>()(
  "Doctor.RendererUnavailable",
  {
    cause: Schema.Defect(),
  },
) {
  override get message() {
    return "The OpenTUI native library failed to load"
  }
}

export class TuiUnavailable extends Schema.TaggedError<TuiUnavailable, { readonly brand: unique symbol }>()(
  "Cli.TuiUnavailable",
  {
    cause: Schema.Defect(),
  },
) {
  override get message() {
    return "The efftui TUI program failed to load"
  }
}

export class ServeUnavailable extends Schema.TaggedError<ServeUnavailable, { readonly brand: unique symbol }>()(
  "Cli.ServeUnavailable",
  {
    cause: Schema.Defect(),
  },
) {
  override get message() {
    return "The efftui serve program failed to load"
  }
}

const loadRenderer = Effect.tryPromise({
  try: () => import("@opentui/core").then((core) => core.resolveRenderLib()),
  catch: (cause) => RendererUnavailable.make({ cause }),
})

const tuiModule = <A>(load: () => Promise<A>) =>
  Effect.tryPromise({ try: load, catch: (cause) => TuiUnavailable.make({ cause }) })

const loadTui = Effect.gen(function* () {
  const { tuiProgram } = yield* tuiModule(() => import("./run-tui.ts"))
  const { appLayer, remoteAppLayer } = yield* tuiModule(() => import("./runtime.ts"))

  return { tuiProgram, appLayer, remoteAppLayer }
})

const checkStartLock = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const directory = yield* fs.makeTempDirectoryScoped()
  const inTemp = ConfigProvider.fromUnknown({ HOME: directory, XDG_CONFIG_HOME: directory, XDG_STATE_HOME: directory })
  const take = acquireStartLock(4100).pipe(Effect.provideService(ConfigProvider.ConfigProvider, inTemp))

  yield* Effect.scoped(take)
  yield* Effect.scoped(take)
}).pipe(Effect.scoped, Effect.withSpan("Doctor.startLock"))

const loadServe = Effect.tryPromise({
  try: () => import("@efftui/serve/serve.ts"),
  catch: (cause) => ServeUnavailable.make({ cause }),
})

const DevToolsPort = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 }))

const serve = Command.make(
  "serve",
  {
    port: Flag.Int("port").pipe(
      Flag.withSchema(DevToolsPort),
      Flag.withDescription("The DevTools port to collect on, which keys the session (default: server.port, 34437)"),
      Flag.optional,
    ),
    agentControl: Flag.Boolean("agent-control").pipe(
      Flag.withDescription("Let agents take the debugger lease from the start"),
      Flag.withDefault(false),
    ),
  },
  (options) =>
    Effect.gen(function* () {
      const teardown = yield* signalTeardown

      yield* Ref.set(teardown, stopSignalIsClean)

      const module = yield* loadServe

      return yield* module.serve(options).pipe(Effect.onExit((served) => Ref.set(teardown, servedTeardown(served))))
    }),
).pipe(Command.withDescription("Run a session with no terminal until it is stopped"))

const doctor = Command.make("doctor", {}, () =>
  Effect.gen(function* () {
    yield* Console.log(`efftui v${packageJson.version}`)
    yield* Console.log(`platform: ${process.platform}-${process.arch}`)
    yield* loadRenderer
    yield* loadTui
    yield* loadServe
    yield* Console.log("renderer: loaded")
    yield* checkStartLock
    yield* Console.log("start lock: acquired and released")
  }),
).pipe(Command.withDescription("Check that efftui can start on this machine"))

const endpointOf = (record: SessionRecord): RemoteEndpoint => ({ apiUrl: record.apiUrl, password: record.password })

const startedSession = (port: number) =>
  ensureSession(port).pipe(
    Effect.catchTags({
      IngestUnavailable: (unavailable) =>
        liveSession(port).pipe(Effect.flatMap(Option.match({ onNone: () => unavailable, onSome: Effect.succeed }))),
    }),
  )

const sessionToAttach = (port: number) =>
  liveSession(port).pipe(Effect.flatMap(Option.match({ onNone: () => startedSession(port), onSome: Effect.succeed })))

const stillCollecting = (port: number) =>
  liveSession(port).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Console.error(`efftui: no session answers on port ${port}`),
        onSome: (session) => Console.log(`session ${session.record.pid} still collecting at ${session.record.apiUrl}`),
      }),
    ),
  )

const tui = Effect.fnUntraced(function* (target: SessionTarget & { readonly embedded: boolean }) {
  const { tuiProgram, appLayer, remoteAppLayer } = yield* loadTui

  if (target.embedded) {
    return yield* tuiProgram(appLayer)
  }

  // Provided here and not at the root: --embedded gets its settings from appLayer, so the root would read the file twice.
  const port = yield* targetPort(target).pipe(Effect.provide(sessionConfigLayer))
  const { record } = yield* sessionToAttach(port)
  const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>()
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  const cwd = yield* fs.realPath(".").pipe(
    Effect.tapCause((cause) => Effect.logDebug("Could not resolve the working directory", cause)),
    Effect.orElseSucceed(() => path.resolve(".")),
  )

  const adopted = target.adopt || Option.isSome(target.session)

  const access = (info: { readonly port: number; readonly cwd: string }) =>
    adopted || isWithin({ path, sessionCwd: info.cwd, directory: cwd })
      ? Option.none<SessionNotAdopted>()
      : Option.some(SessionNotAdopted.make({ port: info.port, cwd, sessionCwd: info.cwd }))

  const relocate = readSessionRecord(port).pipe(
    Effect.map(Option.map(endpointOf)),
    Effect.tapCause((cause) => Effect.logDebug("Could not read the session record", cause)),
    Effect.orElseSucceed(Option.none<RemoteEndpoint>),
    Effect.provideContext(services),
  )

  const endpoint = endpointOf(record)

  yield* tuiProgram((terminal) => remoteAppLayer({ endpoint, relocate, access, terminal })).pipe(
    Effect.ensuring(stillCollecting(port).pipe(Effect.provideContext(services))),
  )
})

const efftui = Command.make(
  "efftui",
  {
    port: sessionFlags.port,
    session: sessionFlags.session,
    adopt: sessionFlags.adopt,
    embedded: Flag.Boolean("embedded").pipe(
      Flag.withDescription(
        "Run the session inside the TUI, ending when it quits, instead of attaching to the session on its port",
      ),
      Flag.withDefault(false),
    ),
  },
  tui,
).pipe(
  Command.withDescription(packageJson.description),
  Command.withSubcommands([doctor, serve, eventsCommand, ...agentCommands]),
)

const isUnreportedFailure = (cause: Cause.Cause<unknown>) =>
  !Cause.hasInterruptsOnly(cause) && cause.pipe(Cause.squash, Runtime.getErrorReported)

const stopSignalIsClean: Runtime.Teardown = (exit, onExit) =>
  Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause) ? onExit(0) : Runtime.defaultTeardown(exit, onExit)

// An interrupted fiber skips error handlers, and the command runner's handlers then leave only the interrupt in the
// exit, so a stop failure reaches the teardown only through the exit serve observed itself.
const servedTeardown =
  (served: Exit.Exit<unknown, unknown>): Runtime.Teardown =>
  (exit, onExit) =>
    stopSignalIsClean(Exit.isFailure(served) ? served : exit, onExit)

/**
 * Runs the efftui command line on `args`: no arguments starts the TUI as a client of the session on its port, starting
 * that session when none runs, and prints where the session still collects when the TUI ends; `--embedded` runs the
 * session inside the TUI instead; `serve` runs a session with no terminal; `--version`, `--help` and `doctor` print and
 * exit.
 */
export const cli = Command.runWith(efftui, config)

/**
 * Runs the efftui command line as the process's main program, on the arguments the process started with. SIGINT and
 * SIGTERM stop the command. A clean serve stop exits 0; interrupted TUI and one-shot commands exit 130.
 */
export const runCli = () => {
  const teardown = Ref.makeUnsafe<Runtime.Teardown>(Runtime.defaultTeardown)

  return efftui.pipe(
    Command.run(config),
    Effect.provideService(signalTeardown, teardown),
    Effect.provide([BunServices.layer, BunCrypto.layer]),
    Effect.tapCauseIf(isUnreportedFailure, Effect.logError),
    Effect.provideService(Logger.LogToStderr, true),
    BunRuntime.runMain({
      disableErrorReporting: true,
      teardown: (exit, onExit) => Ref.getUnsafe(teardown)(exit, onExit),
    }),
  )
}
