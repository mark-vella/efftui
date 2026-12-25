import * as Console from "effect/Console"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Function from "effect/Function"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Ref from "effect/Ref"
import * as Runtime from "effect/Runtime"
import * as Schema from "effect/Schema"
import * as HttpClientError from "effect/http/HttpClientError"

import { Port } from "@efftui/config/Port.ts"
import * as DebuggerDomain from "@efftui/debugger/domain.ts"
import { ClientId } from "@efftui/devtools/domain.ts"
import * as Api from "@efftui/server/Api.ts"
import * as DebuggerApi from "@efftui/server/DebuggerApi.ts"
import * as Ensure from "@efftui/server/ensure.ts"
import { StartLockHeld, StartLockUnavailable } from "@efftui/server/lock.ts"
import { SessionStopFailed, SessionStopUnconfirmed } from "@efftui/server/stop-outcome.ts"
import { SessionRequestFailed } from "@efftui/session/error.ts"

import * as CliErrors from "./errors.ts"
import * as LeaseFile from "./lease-file.ts"
import * as Resolve from "./resolve.ts"

/** How long a read waits for the session (default 10 s). */
export const ReadTimeout = Context.Reference<Duration.Duration>("efftui/cli/ReadTimeout", {
  defaultValue: () => Duration.seconds(10),
})

/** How long a debugger command waits, above the session's own inspector bounds (default 30 s). */
export const CommandTimeout = Context.Reference<Duration.Duration>("efftui/cli/CommandTimeout", {
  defaultValue: () => Duration.seconds(30),
})

export type AgentTarget = Resolve.SessionTarget & { readonly agent: string }

type CliFailure = typeof CliFailure.Type

const CliFailure = Schema.Union([
  SessionRequestFailed,
  CliErrors.NoSession,
  Ensure.EnsureTimedOut,
  Ensure.ServeFailed,
  Ensure.SessionChanged,
  SessionStopFailed,
  SessionStopUnconfirmed,
  Ensure.SessionStillRunning,
  Ensure.StateUnavailable,
  StartLockHeld,
  StartLockUnavailable,
  CliErrors.SessionNotAdopted,
  CliErrors.SessionUnreachable,
  CliErrors.RequestTimedOut,
  CliErrors.UnexpectedResponse,
  CliErrors.WriteOutcomeUnknown,
  CliErrors.ConflictingFlags,
  CliErrors.InvalidEventTopics,
  CliErrors.LeaseFileFailed,
  CliErrors.LeasePersistenceFailed,
  Api.UnauthorizedError,
  Api.OriginForbidden,
  Api.SessionNotReady,
  Api.CursorExpired,
  Api.SpanNotRetained,
  Api.UnknownSeries,
  Api.ClientNotConnected,
  Api.InvalidPollInterval,
  Api.IngestUnavailable,
  Api.SessionExportFailed,
  DebuggerApi.ConsumerRequired,
  DebuggerApi.InvalidInspectorUrl,
  DebuggerApi.FiberNotFound,
  DebuggerApi.DebuggerAlreadyAttached,
  DebuggerApi.InstrumentationConflict,
  DebuggerApi.InstrumentationFailed,
  DebuggerApi.InspectorError,
  DebuggerDomain.NotAttached,
  DebuggerDomain.NotPaused,
  DebuggerDomain.LeaseHeld,
  DebuggerDomain.LeaseNotHeld,
  DebuggerDomain.AgentControlDisabled,
  DebuggerDomain.StaleState,
  DebuggerDomain.CommandBusy,
  DebuggerDomain.OutcomeUnknown,
])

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
    const json = yield* Function.pipe(value, jsonLine(schema), Effect.orDie)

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

const unreadable =
  (session: Resolve.ResolvedSession, access: Resolve.Access) => (error: HttpClientError.HttpClientError) =>
    Option.match(Option.fromUndefinedOr(error.response), {
      onNone: () => CliErrors.SessionUnreachable.make({ port: session.record.port, apiUrl: session.record.apiUrl }),
      onSome: (response) =>
        access === "write" && response.status >= 200 && response.status < 300
          ? CliErrors.WriteOutcomeUnknown.make({ port: session.record.port, apiUrl: session.record.apiUrl })
          : CliErrors.UnexpectedResponse.make({ port: session.record.port, status: Option.some(response.status) }),
    })

type Request<A, E extends CliFailure, R> = Effect.Effect<A, E | HttpClientError.HttpClientError | Schema.SchemaError, R>

const call = Effect.fnUntraced(function* <A, E extends CliFailure, R>(
  session: Resolve.ResolvedSession,
  options: {
    readonly timeout: Context.Reference<Duration.Duration>
    readonly access: Resolve.Access
    readonly request: Request<A, E, R>
  },
) {
  const { access, request } = options
  const duration = yield* options.timeout

  return yield* request.pipe(
    Effect.catchIf(HttpClientError.isHttpClientError, (error) => error.pipe(unreadable(session, access), Effect.fail)),
    Effect.catchIf(Schema.isSchemaError, () =>
      Effect.fail(
        access === "write"
          ? CliErrors.WriteOutcomeUnknown.make({ port: session.record.port, apiUrl: session.record.apiUrl })
          : CliErrors.UnexpectedResponse.make({ port: session.record.port, status: Option.none() }),
      ),
    ),
    Effect.timeoutOrElse({
      duration,
      orElse: () => CliErrors.RequestTimedOut.make({ port: session.record.port, timeout: duration }),
    }),
  )
})

const read = <A, E extends CliFailure, R>(session: Resolve.ResolvedSession, request: Request<A, E, R>) =>
  call(session, { timeout: ReadTimeout, access: "read", request })

const write = <A, E extends CliFailure, R>(session: Resolve.ResolvedSession, request: Request<A, E, R>) =>
  call(session, { timeout: ReadTimeout, access: "write", request })

const agentOf = (target: AgentTarget): DebuggerDomain.Consumer => ({ kind: "agent", name: target.agent })

const attributedTo = (target: AgentTarget) => ({ [Api.ConsumerHeader]: agentOf(target) })

const holding = (maybeLease: Option.Option<DebuggerDomain.LeaseToken>) =>
  Option.match(maybeLease, { onNone: () => ({}), onSome: (token) => ({ [DebuggerApi.LeaseHeader]: token }) })

export const url = Effect.fnUntraced(
  function* (target: AgentTarget) {
    const { record } = yield* Resolve.findOrStartSession(target, "read")
    const file = yield* Resolve.recordFile(record.port).pipe(Effect.orDie)

    return { port: record.port, apiUrl: record.apiUrl, devtoolsUrl: record.devtoolsUrl, record: file, log: record.log }
  },
  printing(
    Schema.Struct({
      port: Port,
      apiUrl: Schema.String,
      devtoolsUrl: Schema.String,
      record: Schema.String,
      log: Schema.String,
    }),
  ),
)

export const info = Effect.fnUntraced(function* (target: AgentTarget) {
  const session = yield* Resolve.findOrStartSession(target, "read")

  return yield* read(session, session.client.session.info())
}, printing(Api.SessionInfo))

export const status = Effect.fnUntraced(function* (target: AgentTarget) {
  const session = yield* Resolve.findSession(target, "read")

  return yield* read(session, session.client.session.session({ query: { cwd: session.cwd } }))
}, printing(Api.SessionView))

export const session = Effect.fnUntraced(function* (target: AgentTarget) {
  const resolvedSession = yield* Resolve.findOrStartSession(target, "read")

  return yield* read(resolvedSession, resolvedSession.client.session.session({ query: { cwd: resolvedSession.cwd } }))
}, printing(Api.SessionView))

const stopping = Effect.fnUntraced(function* (target: AgentTarget) {
  const port = yield* Resolve.targetPort(target)

  return yield* Ensure.stopSession(port, (record) =>
    Resolve.checkSessionAccess(target, "write", record).pipe(Effect.asVoid),
  )
})

/** Stops the session; changing a session started in another directory needs `--adopt` or `--session`. */
export const stop = (target: AgentTarget) => stopping(target).pipe(printing(Ensure.SessionStopped))

/** Stops the session, when one runs, and starts a fresh one on the same port. */
export const restart = Effect.fnUntraced(function* (target: AgentTarget) {
  const port = yield* Resolve.targetPort(target)

  yield* stopping(target)

  return yield* Ensure.ensureSession(port).pipe(Effect.map((restarted) => restarted.info))
}, printing(Api.SessionInfo))

export const clients = Effect.fnUntraced(function* (target: AgentTarget) {
  const resolvedSession = yield* Resolve.findOrStartSession(target, "read")

  return yield* read(resolvedSession, resolvedSession.client.session.clients())
}, printing(Api.ClientsPage))

export const selectClient = Effect.fnUntraced(function* (target: AgentTarget, clientId: number) {
  const resolvedSession = yield* Resolve.findOrStartSession(target, "write")

  return yield* write(
    resolvedSession,
    resolvedSession.client.writes.selectClient({
      headers: attributedTo(target),
      payload: { clientId: ClientId.make(clientId) },
    }),
  )
}, printing(Api.ActiveClientWritten))

const SpansQuery = Schema.Struct({
  limit: Schema.Int.pipe(Schema.OptionFromOptionalKey),
  clientId: ClientId.pipe(Schema.toType, Schema.OptionFromOptionalKey),
})

const SpanQuery = Schema.Struct({
  childLimit: Schema.Int.pipe(Schema.OptionFromOptionalKey),
  eventLimit: Schema.Int.pipe(Schema.OptionFromOptionalKey),
})

export type SpansOptions = {
  readonly spanId: Option.Option<string>
  readonly limit: Option.Option<number>
  readonly client: Option.Option<number>
}

const spanList = Effect.fnUntraced(function* (target: AgentTarget, options: SpansOptions) {
  const resolvedSession = yield* Resolve.findOrStartSession(target, "read")

  const query = yield* Function.pipe(
    {
      limit: options.limit,
      clientId: Option.map(options.client, (client) => ClientId.make(client)),
    },
    Schema.encodeEffect(SpansQuery),
    Effect.orDie,
  )

  return yield* read(resolvedSession, resolvedSession.client.spans.list({ query }))
}, printing(Api.SpansPage))

const spanDetail = Effect.fnUntraced(function* (target: AgentTarget, spanId: string, options: SpansOptions) {
  if (Option.isSome(options.client)) {
    return yield* CliErrors.ConflictingFlags.make({ flags: ["<spanId>", "--client"] })
  }

  const resolvedSession = yield* Resolve.findOrStartSession(target, "read")

  const query = yield* Function.pipe(
    { childLimit: options.limit, eventLimit: options.limit },
    Schema.encodeEffect(SpanQuery),
    Effect.orDie,
  )

  return yield* read(resolvedSession, resolvedSession.client.spans.get({ params: { spanId }, query }))
}, printing(Api.SpanDetail))

export const spans = Effect.fnUntraced(function* (target: AgentTarget, options: SpansOptions) {
  yield* Option.match(options.spanId, {
    onNone: () => spanList(target, options),
    onSome: (spanId) => spanDetail(target, spanId, options),
  })
})

const RefreshPayload = Schema.Struct({ clientId: ClientId.pipe(Schema.toType, Schema.OptionFromOptionalKey) })

export type MetricsOptions = {
  readonly refresh: boolean
  readonly client: Option.Option<number>
  readonly history: Option.Option<string>
}

const seriesHistory = Effect.fnUntraced(function* (target: AgentTarget, key: string, options: MetricsOptions) {
  if (options.refresh || Option.isSome(options.client)) {
    return yield* CliErrors.ConflictingFlags.make({ flags: ["--history", options.refresh ? "--refresh" : "--client"] })
  }

  const resolvedSession = yield* Resolve.findOrStartSession(target, "read")

  return yield* read(resolvedSession, resolvedSession.client.metrics.history({ query: { key } }))
}, printing(Api.SeriesView))

const refreshMetrics = Effect.fnUntraced(
  function* (target: AgentTarget, maybeClient: Option.Option<number>) {
    const resolvedSession = yield* Resolve.findOrStartSession(target, "read")

    const payload = yield* Function.pipe(
      {
        clientId: Option.map(maybeClient, (id) => ClientId.make(id)),
      },
      Schema.encodeEffect(RefreshPayload),
      Effect.orDie,
    )

    return yield* read(resolvedSession, resolvedSession.client.metrics.refresh({ query: {}, payload }))
  },
  printing(Schema.Union([Api.RefreshedMetrics, Api.RefreshStalled])),
)

const currentMetrics = Effect.fnUntraced(function* (target: AgentTarget) {
  const resolvedSession = yield* Resolve.findOrStartSession(target, "read")

  return yield* read(resolvedSession, resolvedSession.client.metrics.current({ query: {} }))
}, printing(Api.MetricsView))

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
  intervalMillis: Schema.Finite.pipe(Schema.OptionFromOptionalKey),
  paused: Schema.Boolean.pipe(Schema.OptionFromOptionalKey),
})

export type PollingOptions = {
  readonly interval: Option.Option<number>
  readonly pause: boolean
  readonly resume: boolean
}

const setPolling = Effect.fnUntraced(function* (target: AgentTarget, options: PollingOptions) {
  if (options.pause && options.resume) {
    return yield* CliErrors.ConflictingFlags.make({ flags: ["--pause", "--resume"] })
  }

  const resolvedSession = yield* Resolve.findOrStartSession(target, "write")

  const payload = yield* Function.pipe(
    {
      intervalMillis: options.interval,
      paused: options.pause || options.resume ? Option.some(options.pause) : Option.none(),
    },
    Schema.encodeEffect(PollingPayload),
    Effect.orDie,
  )

  return yield* write(
    resolvedSession,
    resolvedSession.client.writes.setPolling({ headers: attributedTo(target), payload }),
  )
}, printing(Api.PollingWritten))

const currentPolling = Effect.fnUntraced(function* (target: AgentTarget) {
  const resolvedSession = yield* Resolve.findOrStartSession(target, "read")

  return yield* read(resolvedSession, resolvedSession.client.session.session({ query: {} })).pipe(
    Effect.map((view) => view.polling),
  )
}, printing(Api.PollingView))

export const polling = Effect.fnUntraced(function* (target: AgentTarget, options: PollingOptions) {
  yield* options.pause || options.resume || Option.isSome(options.interval)
    ? setPolling(target, options)
    : currentPolling(target)
})

export const exportSession = Effect.fnUntraced(function* (target: AgentTarget) {
  const resolvedSession = yield* Resolve.findOrStartSession(target, "write")

  return yield* write(resolvedSession, resolvedSession.client.writes.exportSession({ headers: attributedTo(target) }))
}, printing(Api.ExportWritten))

const debuggerSession = Effect.fnUntraced(function* (target: AgentTarget, access: Resolve.Access) {
  const resolvedSession = yield* Resolve.findOrStartSession(target, access)

  yield* LeaseFile.sweepLeases(resolvedSession.record)

  const maybeLease = yield* LeaseFile.storedLease(resolvedSession.record, agentOf(target))

  return { ...resolvedSession, lease: maybeLease, consumer: agentOf(target) }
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
            endsLease(error) ? LeaseFile.forgetLease(agentSession.record, agentSession.consumer, token) : Effect.void,
          ),
        ),
    })

const command = <A, E extends CliFailure, R>(agentSession: DebuggerSession, request: Request<A, E, R>) =>
  call(agentSession, { timeout: CommandTimeout, access: "write", request }).pipe(forgettingEndedLease(agentSession))

const debuggerRead = <A, I, E extends CliFailure, R>(
  schema: Schema.Codec<A, I>,
  request: (session: DebuggerSession) => Request<A, E, R>,
) =>
  Effect.fnUntraced(function* (target: AgentTarget) {
    const agentSession = yield* debuggerSession(target, "read")

    return yield* read(agentSession, request(agentSession)).pipe(forgettingEndedLease(agentSession))
  }, printing(schema))

export const debuggerStatus = debuggerRead(DebuggerDomain.DebuggerStatus, (agentSession) =>
  agentSession.client.debugger.status({ headers: holding(agentSession.lease) }),
)

export const context = debuggerRead(DebuggerApi.ContextView, (agentSession) =>
  agentSession.client.debugger.context({ query: {}, headers: holding(agentSession.lease) }),
)

export const spanStack = debuggerRead(DebuggerApi.SpanStackView, (agentSession) =>
  agentSession.client.debugger.spanStack({ query: {}, headers: holding(agentSession.lease) }),
)

export const fibers = debuggerRead(DebuggerApi.FibersView, (agentSession) =>
  agentSession.client.debugger.fibers({ query: {}, headers: holding(agentSession.lease) }),
)

export const reveal = debuggerRead(DebuggerApi.RevealView, (agentSession) =>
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
      Option.map((generation) => DebuggerDomain.AttachmentGeneration.make(generation)),
      Option.getOrElse(() => current.attachmentGeneration),
    ),
    pauseGeneration: given.pauseGeneration.pipe(
      Option.map((generation) => DebuggerDomain.PauseGeneration.make(generation)),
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
      params: { objectId: DebuggerApi.RemoteObjectId.make(objectId) },
      query: { pauseGeneration },
      headers: holding(agentSession.lease),
    }),
  ).pipe(forgettingEndedLease(agentSession))
}, printing(DebuggerApi.ObjectView))

/**
 * Attaches for this agent and keeps the lease the attach returns. A kept lease the session says has ended is forgotten
 * and the attach is tried once more without it.
 */
export const attach = Effect.fnUntraced(function* (target: AgentTarget, inspectorUrl: string) {
  const agentSession = yield* debuggerSession(target, "write")
  const consumer = agentOf(target)

  const attachHolding = (maybeLease: Option.Option<DebuggerDomain.LeaseToken>) =>
    call(agentSession, {
      timeout: CommandTimeout,
      access: "write",
      request: agentSession.client.debugger.attach({
        headers: holding(maybeLease),
        payload: { url: inspectorUrl, consumer },
      }),
    })

  const release = yield* Ref.make<typeof CliErrors.LeaseReleaseOutcome.Type>(
    CliErrors.LeaseReleaseOutcome.cases.Retained.make({}),
  )

  return yield* Effect.acquireUseRelease(
    attachHolding(agentSession.lease).pipe(
      Effect.catchTags({
        LeaseNotHeld: (ended) =>
          Option.match(agentSession.lease, {
            onNone: () => ended,
            onSome: (token) =>
              LeaseFile.forgetLease(agentSession.record, agentSession.consumer, token).pipe(
                Effect.andThen(attachHolding(Option.none())),
              ),
          }),
      }),
    ),
    (attached) => LeaseFile.storeLease(agentSession.record, consumer, attached.leaseToken).pipe(Effect.as(attached)),
    (attached, exit) => {
      if (Exit.isSuccess(exit) || Option.contains(agentSession.lease, attached.leaseToken)) {
        return Effect.void
      }

      return call(agentSession, {
        timeout: CommandTimeout,
        access: "write",
        request: agentSession.client.debugger.release({
          headers: { [DebuggerApi.LeaseHeader]: attached.leaseToken },
        }),
      }).pipe(
        Effect.andThen(LeaseFile.forgetLease(agentSession.record, consumer, attached.leaseToken)),
        Effect.match({
          onSuccess: () => CliErrors.LeaseReleaseOutcome.cases.Released.make({}),
          onFailure: (failure) => CliErrors.LeaseReleaseOutcome.cases.Failed.make({ failure }),
        }),
        Effect.flatMap((outcome) => Ref.set(release, outcome)),
      )
    },
  ).pipe(
    Effect.catchTags({
      LeaseFileFailed: (save) =>
        Ref.get(release).pipe(
          Effect.flatMap((outcome) => CliErrors.LeasePersistenceFailed.make({ save, release: outcome })),
        ),
    }),
  )
}, printing(DebuggerApi.AttachView))

export const detach = Effect.fnUntraced(function* (target: AgentTarget) {
  const agentSession = yield* debuggerSession(target, "write")
  const lease = Option.getOrUndefined(agentSession.lease)

  yield* command(agentSession, agentSession.client.debugger.detach({ headers: holding(agentSession.lease) }))

  if (lease !== undefined) {
    yield* LeaseFile.forgetLease(agentSession.record, agentSession.consumer, lease)
  }
}, printingNothing)

const generationCommand = <E extends CliFailure, R>(
  request: (
    session: DebuggerSession,
    generations: {
      readonly attachmentGeneration: DebuggerDomain.AttachmentGeneration
      readonly pauseGeneration: DebuggerDomain.PauseGeneration
    },
  ) => Request<void, E, R>,
) =>
  Effect.fnUntraced(function* (target: AgentTarget, generations: Generations) {
    const agentSession = yield* debuggerSession(target, "write")
    const current = yield* generationsFor(agentSession, generations)

    yield* command(agentSession, request(agentSession, current))
  }, printingNothing)

export const pause = generationCommand((agentSession, generations) =>
  agentSession.client.debugger.pause({
    headers: holding(agentSession.lease),
    payload: { attachmentGeneration: generations.attachmentGeneration },
  }),
)

export const resume = generationCommand((agentSession, generations) =>
  agentSession.client.debugger.resume({
    headers: holding(agentSession.lease),
    payload: { attachmentGeneration: generations.attachmentGeneration },
  }),
)

export const interrupt = Effect.fnUntraced(function* (target: AgentTarget, fiberId: number, generations: Generations) {
  const interruptFiber = generationCommand((agentSession, current) =>
    agentSession.client.debugger.interrupt({
      params: { fiberId: DebuggerApi.FiberId.make(fiberId) },
      headers: holding(agentSession.lease),
      payload: current,
    }),
  )

  yield* interruptFiber(target, generations)
})

export const pauseOnDefects = Effect.fnUntraced(function* (
  target: AgentTarget,
  enabled: boolean,
  generations: Generations,
) {
  const setPauseOnDefects = generationCommand((agentSession, current) =>
    agentSession.client.debugger.pauseOnDefects({
      headers: holding(agentSession.lease),
      payload: { enabled, attachmentGeneration: current.attachmentGeneration },
    }),
  )

  yield* setPauseOnDefects(target, generations)
})
