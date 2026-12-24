import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as Argument from "effect/cli/Argument"
import * as Command from "effect/cli/Command"
import * as Flag from "effect/cli/Flag"
import * as FetchHttpClient from "effect/http/FetchHttpClient"

import { Port } from "@efftui/config/Port.ts"
import { sessionConfigLayer } from "@efftui/config/SessionConfig.ts"

const agent = Effect.promise(() => import("./agent.ts"))

type Agent = Effect.Success<typeof agent>

/** The services every agent command reads, built when one runs, so `--version`, `--help` and `doctor` never read the config file. */
export const cliServices = Layer.merge(sessionConfigLayer, FetchHttpClient.layer)

const withAgent = <A, E, R>(run: (implementation: Agent) => Effect.Effect<A, E, R>) => Effect.flatMap(agent, run)

export const sessionFlags = {
  port: Flag.Int("port").pipe(
    Flag.withSchema(Port),
    Flag.withDescription("The DevTools port of the session (default: server.port from the config file)"),
    Flag.optional,
  ),
  session: Flag.Int("session").pipe(
    Flag.withSchema(Port),
    Flag.withDescription("The DevTools port of a session to adopt: change it even if it started in another directory"),
    Flag.optional,
  ),
  adopt: Flag.Boolean("adopt").pipe(
    Flag.withDescription("Change the session even if it started in another directory"),
    Flag.withDefault(false),
  ),
  agent: Flag.String("agent").pipe(
    Flag.withSchema(Schema.NonEmptyString),
    Flag.withDescription("The name this agent acts as, shown to the session as agent:<name> (env EFFTUI_AGENT)"),
    Flag.withFallbackConfig(Config.String("EFFTUI_AGENT")),
    Flag.withDefault("cli"),
  ),
}

const limit = Flag.Int("limit").pipe(
  Flag.withSchema(Schema.Int.check(Schema.isGreaterThan(0))),
  Flag.withDescription("At most this many roots, or children and events of one span"),
  Flag.optional,
)

const client = Flag.Int("client").pipe(Flag.withDescription("A DevTools client id"), Flag.optional)

const generationFlags = {
  attachmentGeneration: Flag.Int("attachment-generation").pipe(
    Flag.withDescription("The attachment the command is meant for (default: the current one)"),
    Flag.optional,
  ),
  pauseGeneration: Flag.Int("pause-generation").pipe(
    Flag.withDescription("The pause the command is meant for (default: the current one)"),
    Flag.optional,
  ),
}

const url = Command.make("url", sessionFlags, (target) => withAgent((cli) => cli.url(target))).pipe(
  Command.withDescription("Print where the session listens and where its record and log are"),
)

const info = Command.make("info", sessionFlags, (target) => withAgent((cli) => cli.info(target))).pipe(
  Command.withDescription("Print the session's info (GET /api/info)"),
)

const sessionGroup = Command.make("session").pipe(
  Command.withSharedFlags(sessionFlags),
  Command.withHandler((target) => withAgent((cli) => cli.session(target))),
  Command.withDescription("Print the session, its clients, polling and debugger (GET /api/session)"),
)

const sessionStatus = Command.make("status", {}, () =>
  Effect.flatMap(sessionGroup, (target) => withAgent((cli) => cli.status(target))),
).pipe(Command.withDescription("Print the session (GET /api/session), or NoSession when none is live"))

const sessionStop = Command.make("stop", {}, () =>
  Effect.flatMap(sessionGroup, (target) => withAgent((cli) => cli.stop(target))),
).pipe(Command.withDescription("Stop the session: SIGTERM, then SIGKILL after 10 s; it exports its spans as it stops"))

const sessionRestart = Command.make("restart", {}, () =>
  Effect.flatMap(sessionGroup, (target) => withAgent((cli) => cli.restart(target))),
).pipe(Command.withDescription("Stop the session and start a fresh one on the same port, then print its info"))

const clientsGroup = Command.make("clients").pipe(
  Command.withSharedFlags(sessionFlags),
  Command.withHandler((target) => withAgent((cli) => cli.clients(target))),
  Command.withDescription("Print the connected DevTools clients (GET /api/clients)"),
)

const selectClient = Command.make("select", { id: Argument.Int("id") }, ({ id }) =>
  Effect.flatMap(clientsGroup, (target) => withAgent((cli) => cli.selectClient(target, id))),
).pipe(Command.withDescription("Make a client the active one (PUT /api/clients/active)"))

const spans = Command.make(
  "spans",
  { ...sessionFlags, spanId: Argument.String("spanId").pipe(Argument.optional), limit, client },
  ({ spanId, limit: spanLimit, client: clientId, ...target }) =>
    withAgent((cli) => cli.spans(target, { spanId, limit: spanLimit, client: clientId })),
).pipe(Command.withDescription("Print the newest root spans, or one span (GET /api/spans[/<spanId>])"))

const metrics = Command.make(
  "metrics",
  {
    ...sessionFlags,
    refresh: Flag.Boolean("refresh").pipe(
      Flag.withDescription("Ask the client for a snapshot now (POST /api/metrics/refresh)"),
      Flag.withDefault(false),
    ),
    client,
    history: Flag.String("history").pipe(
      Flag.withDescription("Print one series' history (GET /api/metrics/history)"),
      Flag.optional,
    ),
  },
  ({ refresh, client: clientId, history, ...target }) =>
    withAgent((cli) => cli.metrics(target, { refresh, client: clientId, history })),
).pipe(Command.withDescription("Print the active client's metrics (GET /api/metrics); --client refreshes that client"))

const polling = Command.make(
  "polling",
  {
    ...sessionFlags,
    interval: Flag.Finite("interval").pipe(
      Flag.withDescription("Milliseconds between metrics requests"),
      Flag.optional,
    ),
    pause: Flag.Boolean("pause").pipe(Flag.withDescription("Stop polling"), Flag.withDefault(false)),
    resume: Flag.Boolean("resume").pipe(Flag.withDescription("Poll again"), Flag.withDefault(false)),
  },
  ({ interval, pause, resume, ...target }) => withAgent((cli) => cli.polling(target, { interval, pause, resume })),
).pipe(Command.withDescription("Print metrics polling, or change it (PUT /api/metrics/polling)"))

const exportSession = Command.make("export", sessionFlags, (target) =>
  withAgent((cli) => cli.exportSession(target)),
).pipe(Command.withDescription("Write the session's spans and metrics to an export file (POST /api/export)"))

const debuggerGroup = Command.make("debugger").pipe(
  Command.withSharedFlags(sessionFlags),
  Command.withHandler((target) => withAgent((cli) => cli.debuggerStatus(target))),
  Command.withDescription("Print the debugger's state (GET /api/debugger)"),
)

const debuggerRead = (name: string, description: string, run: (implementation: Agent) => Agent["context"]) =>
  Command.make(name, {}, () => Effect.flatMap(debuggerGroup, (target) => withAgent((cli) => run(cli)(target)))).pipe(
    Command.withDescription(description),
  )

const debuggerState = debuggerRead(
  "state",
  "Print the debugger's state (GET /api/debugger)",
  (cli) => cli.debuggerStatus,
)

const context = debuggerRead(
  "context",
  "Print the paused fiber's services (GET /api/debugger/context)",
  (cli) => cli.context,
)

const spanStack = debuggerRead(
  "span-stack",
  "Print the paused fiber's spans, innermost first (GET /api/debugger/span-stack)",
  (cli) => cli.spanStack,
)

const fibers = debuggerRead("fibers", "Print the fibers at the pause (GET /api/debugger/fibers)", (cli) => cli.fibers)

const reveal = debuggerRead(
  "reveal",
  "Print what a defect pause revealed (GET /api/debugger/reveal)",
  (cli) => cli.reveal,
)

const object = Command.make(
  "object",
  { objectId: Argument.String("id"), ...generationFlags },
  ({ objectId, ...generations }) =>
    Effect.flatMap(debuggerGroup, (target) => withAgent((cli) => cli.object(target, objectId, generations))),
).pipe(Command.withDescription("Print the properties of a value from the pause (GET /api/debugger/objects/<id>)"))

const attach = Command.make("attach", { url: Argument.String("url") }, (args) =>
  Effect.flatMap(debuggerGroup, (target) => withAgent((cli) => cli.attach(target, args.url))),
).pipe(Command.withDescription("Attach to a debuggee's inspector URL and keep the lease (POST /api/debugger/attach)"))

const detach = Command.make("detach", {}, () =>
  Effect.flatMap(debuggerGroup, (target) => withAgent((cli) => cli.detach(target))),
).pipe(Command.withDescription("Detach and give up the lease (POST /api/debugger/detach)"))

const pause = Command.make("pause", generationFlags, (generations) =>
  Effect.flatMap(debuggerGroup, (target) => withAgent((cli) => cli.pause(target, generations))),
).pipe(Command.withDescription("Pause the debuggee (POST /api/debugger/pause)"))

const resume = Command.make("resume", generationFlags, (generations) =>
  Effect.flatMap(debuggerGroup, (target) => withAgent((cli) => cli.resume(target, generations))),
).pipe(Command.withDescription("Resume the debuggee (POST /api/debugger/resume)"))

const interrupt = Command.make(
  "interrupt",
  { fiberId: Argument.Int("fiberId"), ...generationFlags },
  ({ fiberId, ...generations }) =>
    Effect.flatMap(debuggerGroup, (target) => withAgent((cli) => cli.interrupt(target, fiberId, generations))),
).pipe(Command.withDescription("Interrupt a fiber at the pause (POST /api/debugger/fibers/<id>/interrupt)"))

const pauseOnDefects = Command.make(
  "pause-on-defects",
  { state: Argument.Literals("state", ["on", "off"]), ...generationFlags },
  ({ state, ...generations }) =>
    Effect.flatMap(debuggerGroup, (target) =>
      withAgent((cli) => cli.pauseOnDefects(target, state === "on", generations)),
    ),
).pipe(Command.withDescription("Pause when a fiber dies with a defect, or stop (PUT /api/debugger/pause-on-defects)"))

/**
 * The agent commands exit 1 on a typed failure, which they print as JSON on stdout with its message on stderr.
 */
export const agentCommands = [
  url.pipe(Command.provide(cliServices)),
  info.pipe(Command.provide(cliServices)),
  sessionGroup.pipe(
    Command.withSubcommands([sessionStatus, sessionStop, sessionRestart]),
    Command.provide(cliServices),
  ),
  clientsGroup.pipe(Command.withSubcommands([selectClient]), Command.provide(cliServices)),
  spans.pipe(Command.provide(cliServices)),
  metrics.pipe(Command.provide(cliServices)),
  polling.pipe(Command.provide(cliServices)),
  exportSession.pipe(Command.provide(cliServices)),
  debuggerGroup.pipe(
    Command.withSubcommands([
      debuggerState,
      context,
      spanStack,
      fibers,
      reveal,
      object,
      attach,
      detach,
      pause,
      resume,
      interrupt,
      pauseOnDefects,
    ]),
    Command.provide(cliServices),
  ),
] as const
