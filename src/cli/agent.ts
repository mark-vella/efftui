import * as Console from "effect/Console"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Ref from "effect/Ref"
import * as Runtime from "effect/Runtime"
import * as Schema from "effect/Schema"
import * as HttpClientError from "effect/http/HttpClientError"

import { Port } from "@efftui/config/Port.ts"
import {
  AgentControlDisabled,
  AttachmentGeneration,
  CommandBusy,
  DebuggerStatus,
  LeaseHeld,
  LeaseNotHeld,
  NotAttached,
  NotPaused,
  OutcomeUnknown,
  PauseGeneration,
  StaleState,
} from "@efftui/debugger/domain.ts"
import type { Consumer, LeaseToken } from "@efftui/debugger/domain.ts"
import { ClientId } from "@efftui/devtools/domain.ts"
import {
  ActiveClientWritten,
  ClientNotConnected,
  ClientsPage,
  ConsumerHeader,
  CursorExpired,
  ExportWritten,
  IngestUnavailable,
  InvalidPollInterval,
  MetricsView,
  OriginForbidden,
  PollingView,
  PollingWritten,
  RefreshedMetrics,
  RefreshStalled,
  SeriesView,
  SessionExportFailed,
  SessionInfo,
  SessionNotReady,
  SessionView,
  SpanDetail,
  SpanNotRetained,
  SpansPage,
  UnauthorizedError,
  UnknownSeries,
} from "@efftui/server/Api.ts"
import {
  AttachView,
  ConsumerRequired,
  ContextView,
  DebuggerAlreadyAttached,
  FiberId,
  FibersView,
  FiberNotFound,
  InspectorError,
  InstrumentationConflict,
  InstrumentationFailed,
  InvalidInspectorUrl,
  LeaseHeader,
  ObjectView,
  RemoteObjectId,
  RevealView,
  SpanStackView,
} from "@efftui/server/DebuggerApi.ts"
import {
  EnsureTimedOut,
  ensureSession,
  ServeFailed,
  SessionChanged,
  SessionStillRunning,
  SessionStopped,
  StateUnavailable,
  stopSession,
} from "@efftui/server/ensure.ts"
import { StartLockHeld, StartLockUnavailable } from "@efftui/server/lock.ts"
import { SessionStopFailed, SessionStopUnconfirmed } from "@efftui/server/stop-outcome.ts"
import { SessionRequestFailed } from "@efftui/session/error.ts"

import {
  ConflictingFlags,
  InvalidEventTopics,
  LeaseFileFailed,
  LeasePersistenceFailed,
  LeaseReleaseOutcome,
  NoSession,
  RequestTimedOut,
  SessionNotAdopted,
  SessionUnreachable,
  UnexpectedResponse,
  WriteOutcomeUnknown,
} from "./errors.ts"
import { forgetLease, storedLease, storeLease, sweepLeases } from "./lease-file.ts"
import { checkSessionAccess, findSession, recordFile, resolveSession, targetPort } from "./resolve.ts"
import type { Access, ResolvedSession, SessionTarget } from "./resolve.ts"

/** How long a read waits for the session (default 10 s). */
export const ReadTimeout = Context.Reference<Duration.Duration>("efftui/cli/ReadTimeout", {
  defaultValue: () => Duration.seconds(10),
})

/** How long a debugger command waits, above the session's own inspector bounds (default 30 s). */
export const CommandTimeout = Context.Reference<Duration.Duration>("efftui/cli/CommandTimeout", {
  defaultValue: () => Duration.seconds(30),
})

export type AgentTarget = SessionTarget & { readonly agent: string }

const CliFailure = Schema.Union([
  SessionRequestFailed,
  NoSession,
  EnsureTimedOut,
  ServeFailed,
  SessionChanged,
  SessionStopFailed,
  SessionStopUnconfirmed,
  SessionStillRunning,
  StateUnavailable,
  StartLockHeld,
  StartLockUnavailable,
  SessionNotAdopted,
  SessionUnreachable,
  RequestTimedOut,
  UnexpectedResponse,
  WriteOutcomeUnknown,
  ConflictingFlags,
  InvalidEventTopics,
  LeaseFileFailed,
  LeasePersistenceFailed,
  UnauthorizedError,
  OriginForbidden,
  SessionNotReady,
  CursorExpired,
  SpanNotRetained,
  UnknownSeries,
  ClientNotConnected,
  InvalidPollInterval,
  IngestUnavailable,
  SessionExportFailed,
  ConsumerRequired,
  InvalidInspectorUrl,
  FiberNotFound,
  DebuggerAlreadyAttached,
  InstrumentationConflict,
  InstrumentationFailed,
  InspectorError,
  NotAttached,
  NotPaused,
  LeaseHeld,
  LeaseNotHeld,
  AgentControlDisabled,
  StaleState,
  CommandBusy,
  OutcomeUnknown,
])

type CliFailure = typeof CliFailure.Type

class Reported extends Schema.TaggedError<Reported, { readonly brand: unique symbol }>()("Cli.Reported", {}) {
  override readonly [Runtime.errorExitCode] = 1
  override readonly [Runtime.errorReported] = false

  override get message() {
    return "The command failed with the typed error it printed"
  }
}

const jsonLine = <A, I>(schema: Schema.Codec<A, I>) =>
  Schema.encodeEffect(Schema.fromJsonString(Schema.toCodecJson(schema)))

const encodeFailure = jsonLine(CliFailure)

const printJson = <A, I>(schema: Schema.Codec<A, I>) =>
  Effect.fnUntraced(function* (value: A) {
    const json = yield* jsonLine(schema)(value).pipe(Effect.orDie)

    yield* Console.log(json)
  })

const printFailure = Effect.fnUntraced(function* (failure: CliFailure) {
  const json = yield* encodeFailure(failure).pipe(Effect.orDie)

  yield* Console.log(json)
  yield* Console.error(`efftui: ${failure.message}`)

  return yield* Reported.make({})
})

const printing =
  <A, I>(schema: Schema.Codec<A, I>) =>
  <R>(command: Effect.Effect<A, CliFailure, R>) =>
    command.pipe(
      Effect.flatMap(printJson(schema)),
      Effect.catch(printFailure),
      Effect.provideService(Logger.LogToStderr, true),
    )

export const printingNothing = <R>(command: Effect.Effect<void, CliFailure, R>) =>
  command.pipe(Effect.catch(printFailure), Effect.provideService(Logger.LogToStderr, true))

const unreadable = (session: ResolvedSession, access: Access) => (error: HttpClientError.HttpClientError) =>
  Option.match(Option.fromUndefinedOr(error.response), {
    onNone: () => SessionUnreachable.make({ port: session.record.port, apiUrl: session.record.apiUrl }),
    onSome: (response) =>
      access === "write" && response.status >= 200 && response.status < 300
        ? WriteOutcomeUnknown.make({ port: session.record.port, apiUrl: session.record.apiUrl })
        : UnexpectedResponse.make({ port: session.record.port, status: Option.some(response.status) }),
  })

type Request<A, E extends CliFailure, R> = Effect.Effect<A, E | HttpClientError.HttpClientError | Schema.SchemaError, R>

const call = Effect.fnUntraced(function* <A, E extends CliFailure, R>(
  session: ResolvedSession,
  timeout: Context.Reference<Duration.Duration>,
  request: Request<A, E, R>,
  access: Access = "read",
) {
  const duration = yield* timeout

  return yield* request.pipe(
    Effect.catchIf(HttpClientError.isHttpClientError, (error) => error.pipe(unreadable(session, access), Effect.fail)),
    Effect.catchIf(Schema.isSchemaError, () =>
      Effect.fail(
        access === "write"
          ? WriteOutcomeUnknown.make({ port: session.record.port, apiUrl: session.record.apiUrl })
          : UnexpectedResponse.make({ port: session.record.port, status: Option.none() }),
      ),
    ),
    Effect.timeoutOrElse({
      duration,
      orElse: () => Effect.fail(RequestTimedOut.make({ port: session.record.port, timeout: duration })),
    }),
  )
})

const read = <A, E extends CliFailure, R>(session: ResolvedSession, request: Request<A, E, R>) =>
  call(session, ReadTimeout, request)

const write = <A, E extends CliFailure, R>(session: ResolvedSession, request: Request<A, E, R>) =>
  call(session, ReadTimeout, request, "write")

const agentOf = (target: AgentTarget): Consumer => ({ kind: "agent", name: target.agent })

const attributedTo = (target: AgentTarget) => ({ [ConsumerHeader]: agentOf(target) })

const holding = (lease: Option.Option<LeaseToken>) =>
  Option.match(lease, { onNone: () => ({}), onSome: (token) => ({ [LeaseHeader]: token }) })

const resolved = (target: AgentTarget, access: Access) => resolveSession(target, access)

const SessionLocation = Schema.Struct({
  port: Port,
  apiUrl: Schema.String,
  devtoolsUrl: Schema.String,
  record: Schema.String,
  log: Schema.String,
})

export const url = Effect.fnUntraced(function* (target: AgentTarget) {
  const { record } = yield* resolved(target, "read")

  return {
    port: record.port,
    apiUrl: record.apiUrl,
    devtoolsUrl: record.devtoolsUrl,
    record: yield* recordFile(record.port).pipe(Effect.orDie),
    log: record.log,
  }
}, printing(SessionLocation))

export const info = Effect.fnUntraced(function* (target: AgentTarget) {
  const session = yield* resolved(target, "read")

  return yield* read(session, session.client.session.info())
}, printing(SessionInfo))

export const status = Effect.fnUntraced(function* (target: AgentTarget) {
  const session = yield* findSession(target, "read")

  return yield* read(session, session.client.session.session({ query: { cwd: session.cwd } }))
}, printing(SessionView))

export const session = Effect.fnUntraced(function* (target: AgentTarget) {
  const resolvedSession = yield* resolved(target, "read")

  return yield* read(resolvedSession, resolvedSession.client.session.session({ query: { cwd: resolvedSession.cwd } }))
}, printing(SessionView))

const stopping = Effect.fnUntraced(function* (target: AgentTarget) {
  const port = yield* targetPort(target)

  return yield* stopSession(port, (record) => checkSessionAccess(target, "write", record).pipe(Effect.asVoid))
})

/** Stops the session; changing a session started in another directory needs `--adopt` or `--session`. */
export const stop = Effect.fnUntraced(function* (target: AgentTarget) {
  return yield* stopping(target)
}, printing(SessionStopped))

/** Stops the session, when one runs, and starts a fresh one on the same port. */
export const restart = Effect.fnUntraced(function* (target: AgentTarget) {
  const port = yield* targetPort(target)

  yield* stopping(target)

  const restarted = yield* ensureSession(port)

  return restarted.info
}, printing(SessionInfo))

export const clients = Effect.fnUntraced(function* (target: AgentTarget) {
  const resolvedSession = yield* resolved(target, "read")

  return yield* read(resolvedSession, resolvedSession.client.session.clients())
}, printing(ClientsPage))

export const selectClient = Effect.fnUntraced(function* (target: AgentTarget, clientId: number) {
  const resolvedSession = yield* resolved(target, "write")

  return yield* write(
    resolvedSession,
    resolvedSession.client.writes.selectClient({
      headers: attributedTo(target),
      payload: { clientId: ClientId.make(clientId) },
    }),
  )
}, printing(ActiveClientWritten))

const SpansQuery = Schema.Struct({
  limit: Schema.OptionFromOptionalKey(Schema.Int),
  clientId: ClientId.pipe(Schema.toType, Schema.OptionFromOptionalKey),
})

const SpanQuery = Schema.Struct({
  childLimit: Schema.OptionFromOptionalKey(Schema.Int),
  eventLimit: Schema.OptionFromOptionalKey(Schema.Int),
})

export type SpansOptions = {
  readonly spanId: Option.Option<string>
  readonly limit: Option.Option<number>
  readonly client: Option.Option<number>
}

const spanList = Effect.fnUntraced(function* (target: AgentTarget, options: SpansOptions) {
  const resolvedSession = yield* resolved(target, "read")

  const query = yield* Schema.encodeEffect(SpansQuery)({
    limit: options.limit,
    clientId: Option.map(options.client, (client) => ClientId.make(client)),
  }).pipe(Effect.orDie)

  return yield* read(resolvedSession, resolvedSession.client.spans.list({ query }))
}, printing(SpansPage))

const spanDetail = Effect.fnUntraced(function* (target: AgentTarget, spanId: string, options: SpansOptions) {
  if (Option.isSome(options.client)) {
    return yield* ConflictingFlags.make({ flags: ["<spanId>", "--client"] })
  }

  const resolvedSession = yield* resolved(target, "read")

  const query = yield* Schema.encodeEffect(SpanQuery)({ childLimit: options.limit, eventLimit: options.limit }).pipe(
    Effect.orDie,
  )

  return yield* read(resolvedSession, resolvedSession.client.spans.get({ params: { spanId }, query }))
}, printing(SpanDetail))

export const spans = Effect.fnUntraced(function* (target: AgentTarget, options: SpansOptions) {
  yield* Option.match(options.spanId, {
    onNone: () => spanList(target, options),
    onSome: (spanId) => spanDetail(target, spanId, options),
  })
})

const RefreshPayload = Schema.Struct({ clientId: ClientId.pipe(Schema.toType, Schema.OptionFromOptionalKey) })

const Refreshed = Schema.Union([RefreshedMetrics, RefreshStalled])

export type MetricsOptions = {
  readonly refresh: boolean
  readonly client: Option.Option<number>
  readonly history: Option.Option<string>
}

const seriesHistory = Effect.fnUntraced(function* (target: AgentTarget, key: string, options: MetricsOptions) {
  if (options.refresh || Option.isSome(options.client)) {
    return yield* ConflictingFlags.make({ flags: ["--history", options.refresh ? "--refresh" : "--client"] })
  }

  const resolvedSession = yield* resolved(target, "read")

  return yield* read(resolvedSession, resolvedSession.client.metrics.history({ query: { key } }))
}, printing(SeriesView))

const refreshMetrics = Effect.fnUntraced(function* (target: AgentTarget, client: Option.Option<number>) {
  const resolvedSession = yield* resolved(target, "read")

  const payload = yield* Schema.encodeEffect(RefreshPayload)({
    clientId: Option.map(client, (id) => ClientId.make(id)),
  }).pipe(Effect.orDie)

  return yield* read(resolvedSession, resolvedSession.client.metrics.refresh({ query: {}, payload }))
}, printing(Refreshed))

const currentMetrics = Effect.fnUntraced(function* (target: AgentTarget) {
  const resolvedSession = yield* resolved(target, "read")

  return yield* read(resolvedSession, resolvedSession.client.metrics.current({ query: {} }))
}, printing(MetricsView))

export const metrics = Effect.fnUntraced(function* (target: AgentTarget, options: MetricsOptions) {
  yield* Option.match(options.history, {
    onSome: (key) => seriesHistory(target, key, options),
    onNone: () =>
      options.refresh || Option.isSome(options.client)
        ? refreshMetrics(target, options.client)
        : currentMetrics(target),
  })
})

const PollingPayload = Schema.Struct({
  intervalMillis: Schema.OptionFromOptionalKey(Schema.Finite),
  paused: Schema.OptionFromOptionalKey(Schema.Boolean),
})

export type PollingOptions = {
  readonly interval: Option.Option<number>
  readonly pause: boolean
  readonly resume: boolean
}

const setPolling = Effect.fnUntraced(function* (target: AgentTarget, options: PollingOptions) {
  if (options.pause && options.resume) {
    return yield* ConflictingFlags.make({ flags: ["--pause", "--resume"] })
  }

  const resolvedSession = yield* resolved(target, "write")

  const payload = yield* Schema.encodeEffect(PollingPayload)({
    intervalMillis: options.interval,
    paused: options.pause || options.resume ? Option.some(options.pause) : Option.none(),
  }).pipe(Effect.orDie)

  return yield* write(
    resolvedSession,
    resolvedSession.client.writes.setPolling({ headers: attributedTo(target), payload }),
  )
}, printing(PollingWritten))

const currentPolling = Effect.fnUntraced(function* (target: AgentTarget) {
  const resolvedSession = yield* resolved(target, "read")
  const view = yield* read(resolvedSession, resolvedSession.client.session.session({ query: {} }))

  return view.polling
}, printing(PollingView))

export const polling = Effect.fnUntraced(function* (target: AgentTarget, options: PollingOptions) {
  yield* options.pause || options.resume || Option.isSome(options.interval)
    ? setPolling(target, options)
    : currentPolling(target)
})

export const exportSession = Effect.fnUntraced(function* (target: AgentTarget) {
  const resolvedSession = yield* resolved(target, "write")

  return yield* write(resolvedSession, resolvedSession.client.writes.exportSession({ headers: attributedTo(target) }))
}, printing(ExportWritten))

const debuggerSession = Effect.fnUntraced(function* (target: AgentTarget, access: Access) {
  const resolvedSession = yield* resolved(target, access)

  yield* sweepLeases(resolvedSession.record)

  const lease = yield* storedLease(resolvedSession.record, agentOf(target))

  return { ...resolvedSession, lease, consumer: agentOf(target) }
})

type DebuggerSession = Effect.Success<ReturnType<typeof debuggerSession>>

const endsLease = Predicate.or(
  Predicate.or(Predicate.isTagged("LeaseNotHeld"), Predicate.isTagged("LeaseHeld")),
  Predicate.isTagged("NotAttached"),
)

const forgettingEndedLease =
  (agentSession: DebuggerSession) =>
  <A, E, R>(command: Effect.Effect<A, E, R>) =>
    Option.match(agentSession.lease, {
      onNone: () => command,
      onSome: (token) =>
        command.pipe(
          Effect.tapError((error) =>
            endsLease(error) ? forgetLease(agentSession.record, agentSession.consumer, token) : Effect.void,
          ),
        ),
    })

const command = <A, E extends CliFailure, R>(agentSession: DebuggerSession, request: Request<A, E, R>) =>
  call(agentSession, CommandTimeout, request, "write").pipe(forgettingEndedLease(agentSession))

const debuggerRead = <A, I, E extends CliFailure, R>(
  schema: Schema.Codec<A, I>,
  request: (session: DebuggerSession) => Request<A, E, R>,
) =>
  Effect.fnUntraced(function* (target: AgentTarget) {
    const agentSession = yield* debuggerSession(target, "read")

    return yield* read(agentSession, request(agentSession)).pipe(forgettingEndedLease(agentSession))
  }, printing(schema))

export const debuggerStatus = debuggerRead(DebuggerStatus, (agentSession) =>
  agentSession.client.debugger.status({ headers: holding(agentSession.lease) }),
)

export const context = debuggerRead(ContextView, (agentSession) =>
  agentSession.client.debugger.context({ query: {}, headers: holding(agentSession.lease) }),
)

export const spanStack = debuggerRead(SpanStackView, (agentSession) =>
  agentSession.client.debugger.spanStack({ query: {}, headers: holding(agentSession.lease) }),
)

export const fibers = debuggerRead(FibersView, (agentSession) =>
  agentSession.client.debugger.fibers({ query: {}, headers: holding(agentSession.lease) }),
)

export const reveal = debuggerRead(RevealView, (agentSession) =>
  agentSession.client.debugger.reveal({ query: {}, headers: holding(agentSession.lease) }),
)

/** Generations a command names: each given one, or the session's current one. */
export type Generations = {
  readonly attachmentGeneration: Option.Option<number>
  readonly pauseGeneration: Option.Option<number>
}

const generationsFor = Effect.fnUntraced(function* (agentSession: DebuggerSession, given: Generations) {
  const current = yield* read(
    agentSession,
    agentSession.client.debugger.status({ headers: holding(agentSession.lease) }),
  ).pipe(forgettingEndedLease(agentSession))

  return {
    attachmentGeneration: given.attachmentGeneration.pipe(
      Option.map((generation) => AttachmentGeneration.make(generation)),
      Option.getOrElse(() => current.attachmentGeneration),
    ),
    pauseGeneration: given.pauseGeneration.pipe(
      Option.map((generation) => PauseGeneration.make(generation)),
      Option.getOrElse(() => current.pauseGeneration),
    ),
  }
})

export const object = Effect.fnUntraced(function* (target: AgentTarget, objectId: string, generations: Generations) {
  const agentSession = yield* debuggerSession(target, "read")
  const { pauseGeneration } = yield* generationsFor(agentSession, generations)

  return yield* read(
    agentSession,
    agentSession.client.debugger.object({
      params: { objectId: RemoteObjectId.make(objectId) },
      query: { pauseGeneration },
      headers: holding(agentSession.lease),
    }),
  ).pipe(forgettingEndedLease(agentSession))
}, printing(ObjectView))

/**
 * Attaches for this agent and keeps the lease the attach returns. A kept lease the session says has ended is forgotten
 * and the attach is tried once more without it.
 */
export const attach = Effect.fnUntraced(function* (target: AgentTarget, inspectorUrl: string) {
  const agentSession = yield* debuggerSession(target, "write")
  const consumer = agentOf(target)

  const attachHolding = (lease: Option.Option<LeaseToken>) =>
    call(
      agentSession,
      CommandTimeout,
      agentSession.client.debugger.attach({ headers: holding(lease), payload: { url: inspectorUrl, consumer } }),
      "write",
    )

  const release = yield* Ref.make<typeof LeaseReleaseOutcome.Type>(LeaseReleaseOutcome.cases.Retained.make({}))

  return yield* Effect.acquireUseRelease(
    attachHolding(agentSession.lease).pipe(
      Effect.catchTag("LeaseNotHeld", (ended) =>
        Option.isSome(agentSession.lease)
          ? forgetLease(agentSession.record, agentSession.consumer, agentSession.lease.value).pipe(
              Effect.andThen(attachHolding(Option.none())),
            )
          : Effect.fail(ended),
      ),
    ),
    (attached) => storeLease(agentSession.record, consumer, attached.leaseToken).pipe(Effect.as(attached)),
    (attached, exit) => {
      if (Exit.isSuccess(exit) || Option.contains(agentSession.lease, attached.leaseToken)) {
        return Effect.void
      }

      return call(
        agentSession,
        CommandTimeout,
        agentSession.client.debugger.release({ headers: { [LeaseHeader]: attached.leaseToken } }),
        "write",
      ).pipe(
        Effect.andThen(forgetLease(agentSession.record, consumer, attached.leaseToken)),
        Effect.match({
          onSuccess: () => LeaseReleaseOutcome.cases.Released.make({}),
          onFailure: (failure) => LeaseReleaseOutcome.cases.Failed.make({ failure }),
        }),
        Effect.flatMap((outcome) => Ref.set(release, outcome)),
      )
    },
  ).pipe(
    Effect.catchTag("LeaseFileFailed", (save) =>
      Ref.get(release).pipe(
        Effect.flatMap((outcome) => Effect.fail(LeasePersistenceFailed.make({ save, release: outcome }))),
      ),
    ),
  )
}, printing(AttachView))

export const detach = Effect.fnUntraced(function* (target: AgentTarget) {
  const agentSession = yield* debuggerSession(target, "write")

  yield* command(agentSession, agentSession.client.debugger.detach({ headers: holding(agentSession.lease) }))

  if (Option.isSome(agentSession.lease)) {
    yield* forgetLease(agentSession.record, agentSession.consumer, agentSession.lease.value)
  }
}, printingNothing)

const generationCommand = <E extends CliFailure, R>(
  request: (
    session: DebuggerSession,
    generations: { readonly attachmentGeneration: AttachmentGeneration; readonly pauseGeneration: PauseGeneration },
  ) => Request<void, E, R>,
) =>
  Effect.fnUntraced(function* (target: AgentTarget, generations: Generations) {
    const agentSession = yield* debuggerSession(target, "write")
    const current = yield* generationsFor(agentSession, generations)

    yield* command(agentSession, request(agentSession, current))
  }, printingNothing)

export const pause = generationCommand((agentSession, { attachmentGeneration }) =>
  agentSession.client.debugger.pause({ headers: holding(agentSession.lease), payload: { attachmentGeneration } }),
)

export const resume = generationCommand((agentSession, { attachmentGeneration }) =>
  agentSession.client.debugger.resume({ headers: holding(agentSession.lease), payload: { attachmentGeneration } }),
)

export const interrupt = Effect.fnUntraced(function* (target: AgentTarget, fiberId: number, generations: Generations) {
  yield* generationCommand((agentSession, current) =>
    agentSession.client.debugger.interrupt({
      params: { fiberId: FiberId.make(fiberId) },
      headers: holding(agentSession.lease),
      payload: current,
    }),
  )(target, generations)
})

export const pauseOnDefects = Effect.fnUntraced(function* (
  target: AgentTarget,
  enabled: boolean,
  generations: Generations,
) {
  yield* generationCommand((agentSession, { attachmentGeneration }) =>
    agentSession.client.debugger.pauseOnDefects({
      headers: holding(agentSession.lease),
      payload: { enabled, attachmentGeneration },
    }),
  )(target, generations)
})
