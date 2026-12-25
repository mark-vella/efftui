import * as Array from "effect/Array"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as HashMap from "effect/HashMap"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import * as Semaphore from "effect/Semaphore"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"
import * as HttpApiClient from "effect/http-api/HttpApiClient"
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import * as HttpClientRequest from "effect/http/HttpClientRequest"

import * as DebuggerDomain from "@efftui/debugger/domain.ts"
import { ServerStatus } from "@efftui/devtools/domain.ts"
import type { ClientsView } from "@efftui/devtools/domain.ts"
import { emptyFrame, SelectionGeneration } from "@efftui/metrics/frame.ts"
import { PollingStatus } from "@efftui/metrics/polling.ts"
import type { PolledMetrics } from "@efftui/metrics/polling.ts"
import * as Api from "@efftui/server/Api.ts"
import { LeaseHeader } from "@efftui/server/DebuggerApi.ts"
import { Username } from "@efftui/server/auth.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import type { SessionNotAdopted } from "@efftui/session/error.ts"
import { SessionRequestFailed } from "@efftui/session/error.ts"
import { ProjectionRevision } from "@efftui/session/projection.ts"
import type { Projection } from "@efftui/session/projection.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"

import packageJson from "#package.json" with { type: "json" }

import { RemoteSessionIncompatible, socketServerError } from "./errors.ts"

/** Where a session's API listens and the password from its record. */
export type RemoteEndpoint = { readonly apiUrl: string; readonly password: Redacted.Redacted }

/** The local write refusal for a session snapshot, or `None` when the caller may write. */
export type RemoteAccess = (info: Api.SessionInfo) => Option.Option<SessionNotAdopted>

/** Where the session is now, read before every reconnect; `None` keeps the endpoint the client last used. */
export type Relocate = Effect.Effect<Option.Option<RemoteEndpoint>>

export type RemoteTimings = {
  /** How long the event stream may take to answer with its response headers. */
  readonly connect: Duration.Duration
  /** How long the event stream may go without an event, heartbeats included, before it is dropped. */
  readonly stall: Duration.Duration
  /** How long to wait before reconnecting, except after `resync.required`. */
  readonly reconnect: Duration.Duration
  /** How long a read or a shared write may take. */
  readonly request: Duration.Duration
  /** How long a debugger verb may take. */
  readonly command: Duration.Duration
}

export const RemoteTimings = Context.Reference<RemoteTimings>("efftui/remote/RemoteTimings", {
  defaultValue: () => ({
    connect: Duration.seconds(2),
    stall: Duration.seconds(30),
    reconnect: Duration.seconds(1),
    request: Duration.seconds(10),
    command: Duration.seconds(30),
  }),
})

export type Disconnect = Data.TaggedEnum<{
  ResyncRequired: {}
  Ended: {}
  ConnectTimedOut: {}
  Stalled: {}
  Failed: { readonly message: string }
}>

export const Disconnect = Data.taggedEnum<Disconnect>()

export const describeDisconnect = Disconnect.$match({
  ResyncRequired: () => "the session needs a fresh snapshot",
  Ended: () => "the session event stream ended",
  ConnectTimedOut: () => "the session did not answer in time",
  Stalled: () => "no events arrived in time",
  Failed: (failed) => failed.message,
})

/**
 * The event stream to the session. `Connected` once its snapshot is applied, with the efftui version the session runs;
 * `Reconnecting` names why the last connection ended and counts the attempts since the session last answered.
 */
export type RemoteConnection = Data.TaggedEnum<{
  Connecting: {}
  Connected: {
    readonly instanceId: Api.InstanceId
    readonly version: string
    readonly readOnly?: SessionNotAdopted | undefined
  }
  Reconnecting: { readonly reason: Disconnect; readonly attempt: number }
}>

export const RemoteConnection = Data.taggedEnum<RemoteConnection>()

export class RemoteSessionUnavailable extends Schema.TaggedError<
  RemoteSessionUnavailable,
  { readonly brand: unique symbol }
>()("Remote.SessionUnavailable", { apiUrl: Schema.String, timeout: Schema.Duration }) {
  override get message() {
    return `Could not load the initial state from the session at ${this.apiUrl} within ${Duration.format(this.timeout)}. Try opening the TUI again`
  }
}

export type SessionClient = HttpApiClient.ForApi<typeof Api.Api, SessionRequestFailed>

type Transport =
  | HttpClientError.HttpClientError
  | Schema.SchemaError
  | Api.UnauthorizedError
  | Api.OriginForbidden
  | Cause.TimeoutError

const isRefused = Schema.is(Schema.Union([Api.UnauthorizedError, Api.OriginForbidden]))

const isTransport = <E>(error: E): error is Extract<E, Transport> =>
  HttpClientError.isHttpClientError(error) ||
  Schema.isSchemaError(error) ||
  Cause.isTimeoutError(error) ||
  isRefused(error)

const transportReason = (cause: Transport): SessionRequestFailed["reason"] => {
  if (Cause.isTimeoutError(cause)) {
    return "TimedOut"
  }

  if (isRefused(cause)) {
    return "Refused"
  }

  if (Schema.isSchemaError(cause)) {
    return "InvalidResponse"
  }

  return "Unavailable"
}

/**
 * `effect` sent to the session within `timeout`. A request without an acknowledged response, refused access,
 * or answered with a body this client cannot read, fails with `SessionRequestFailed`.
 */
export const requested =
  (call: { readonly operation: string; readonly timeout: Duration.Duration }) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.timeout(call.timeout),
      Effect.catchIf(isTransport, (cause) =>
        SessionRequestFailed.make({
          operation: call.operation,
          reason: transportReason(cause),
        }),
      ),
      Effect.withSpan(`Remote.${call.operation}`),
    )

const firstMessage = (cause: Cause.Cause<unknown>) =>
  cause.pipe(
    Cause.prettyErrors,
    Array.head,
    Option.map((error) => error.message),
    Option.getOrElse(() => "the session connection failed"),
  )

const failedWith = (cause: Cause.Cause<unknown>) => Disconnect.Failed({ message: firstMessage(cause) })

export const serverStatusOf: (status: Api.IngestStatus) => ServerStatus = Api.IngestStatus.match({
  Stopped: () => ServerStatus.Stopped(),
  Starting: (starting) => ServerStatus.Starting({ port: starting.port }),
  Listening: (listening) => ServerStatus.Listening({ port: listening.port }),
  Failed: (failed) => ServerStatus.Failed({ port: failed.port, cause: Cause.fail(socketServerError(failed.reason)) }),
})

const clientsViewOf = (page: Api.ClientsPage): ClientsView => ({ clients: page.clients, active: page.active })

const setIfChanged = <A>(ref: SubscriptionRef.SubscriptionRef<A>, next: A) =>
  SubscriptionRef.updateSome(ref, (current) => (Equal.equals(current, next) ? Option.none() : Option.some(next)))

const applied = (tree: SpanTree.SpanTree, sync: Api.SpanTreeSync): SpanTree.SpanTree =>
  SpanTree.restoreParents(
    Api.SpanTreeSync.match(sync, {
      Full: (full) => full.tree,
      Changed: (changed) => ({
        ...changed.tree,
        nodes: HashMap.union(HashMap.removeMany(tree.nodes, changed.removed), changed.tree.nodes),
      }),
    }),
  )

type HeldTree = { readonly instance: Api.InstanceId; readonly version: Api.SpanTreeVersion }

const initialPolled: PolledMetrics = {
  status: PollingStatus.cases.Idle.make({}),
  frame: emptyFrame(Option.none(), SelectionGeneration.make(0)),
}

const initialDebugger: DebuggerDomain.DebuggerUpdate = {
  status: {
    state: DebuggerDomain.DebuggerState.cases.Detached.make({}),
    attachmentGeneration: DebuggerDomain.AttachmentGeneration.make(0),
    pauseGeneration: DebuggerDomain.PauseGeneration.make(0),
    leaseGeneration: Option.some(DebuggerDomain.LeaseGeneration.make(0)),
    authorityId: Option.none(),
    controller: Option.none(),
    agentControl: false,
    agentControlSetBy: Option.none(),
  },
  change: DebuggerDomain.DebuggerChange.cases.Started.make({}),
}

/**
 * One session, read through its HTTP contract and event stream: the state its tags read, kept current by one event
 * stream connection that reconnects, and the span tree, fetched as what changed since the tree this client holds after
 * every `spans.changed`.
 *
 * - The stream reconnects after `RemoteTimings.reconnect`, at once after `resync.required`, and is dropped when it
 *   sends nothing for `stall`. Every connection starts with a fresh snapshot, applied against source-owned projection revisions. Before each
 *   reconnect, `relocate` says where the session is now, so a session started again elsewhere is followed.
 * - The stream carries `lease`, the debugger lease this client holds, so the session binds that lease to the stream
 *   and keeps it through a reconnect within `TuiReconnectGrace`. When the lease changes, the stream reconnects at once
 *   to carry the new one.
 * - The layer is ready once the first snapshot and span tree are in, and fails with `RemoteSessionUnavailable` when
 *   they do not arrive within `connect` plus `request`.
 */
export class RemoteSession extends Context.Service<
  RemoteSession,
  {
    readonly client: SessionClient
    readonly timings: RemoteTimings
    readonly connection: SubscriptionRef.SubscriptionRef<RemoteConnection>
    readonly ingest: SubscriptionRef.SubscriptionRef<ServerStatus>
    readonly clients: SubscriptionRef.SubscriptionRef<ClientsView>
    readonly polled: SubscriptionRef.SubscriptionRef<PolledMetrics>
    readonly interval: SubscriptionRef.SubscriptionRef<Duration.Duration>
    readonly debugger: SubscriptionRef.SubscriptionRef<DebuggerDomain.DebuggerUpdate>
    readonly tree: SubscriptionRef.SubscriptionRef<SpanTree.SpanTree>
    readonly lease: SubscriptionRef.SubscriptionRef<Option.Option<DebuggerDomain.LeaseToken>>
    readonly incompatible: Effect.Effect<never, RemoteSessionIncompatible>
    /** Reads what changed in the span tree now, rather than at the next `spans.changed`. */
    readonly syncSpans: Effect.Effect<void, SessionRequestFailed>
    /** Source-owned observations, ordered together with acknowledged writes. */
    readonly observations: {
      readonly ingest: Stream.Stream<Projection<ServerStatus>>
      readonly clients: Stream.Stream<Projection<ClientsView>>
      readonly poller: Stream.Stream<
        Projection<{ readonly polled: PolledMetrics; readonly interval: Duration.Duration }>
      >
      readonly debugger: Stream.Stream<Projection<DebuggerDomain.DebuggerUpdate>>
    }
    /** Acknowledged writes are applied before returning, so callers read their own write immediately. */
    readonly written: {
      readonly polling: (written: {
        readonly instanceId: Api.InstanceId
        readonly projection: Api.PollerProjection
      }) => Effect.Effect<void>
      readonly reset: (written: {
        readonly instanceId: Api.InstanceId
        readonly projection: Api.PollerProjection
      }) => Effect.Effect<void>
      readonly active: (written: {
        readonly instanceId: Api.InstanceId
        readonly projection: Api.ClientsProjection
      }) => Effect.Effect<void>
      readonly ingest: (written: {
        readonly instanceId: Api.InstanceId
        readonly projection: Api.IngestProjection
      }) => Effect.Effect<void>
    }
  }
>()("@markvella/efftui/remote/RemoteSession") {}

export type RemoteSessionOptions = {
  readonly endpoint: RemoteEndpoint
  readonly relocate?: Relocate | undefined
  readonly access?: RemoteAccess | undefined
}

export const remoteSessionLayer = (options: RemoteSessionOptions) =>
  Layer.effect(
    RemoteSession,
    Effect.gen(function* () {
      const { endpoint, relocate = Effect.succeedNone, access = () => Option.none() } = options

      const timings = yield* RemoteTimings
      const http = yield* HttpClient.HttpClient
      const current = yield* Ref.make({ endpoint, snapshot: Option.none<Api.SessionInfo>() })

      const authorized = HttpApiMiddleware.layerClient(Api.Authorization, (outgoing) =>
        Ref.get(current).pipe(
          Effect.flatMap((session) =>
            outgoing.next(
              HttpClientRequest.basicAuth(outgoing.request, Username, Redacted.value(session.endpoint.password)),
            ),
          ),
        ),
      )

      const located = HttpClient.mapRequestEffect(
        http,
        Effect.fnUntraced(function* (request) {
          const {
            endpoint: { apiUrl },
            snapshot: maybeSnapshot,
          } = yield* Ref.get(current)

          const read =
            request.method === "GET" ||
            request.method === "HEAD" ||
            (request.method === "POST" && request.url === "/api/metrics/refresh")

          if (!read) {
            const maybeRefusal = Option.match(maybeSnapshot, {
              onNone: () => Option.some<SessionRequestFailed["reason"]>("Unavailable"),
              onSome: access,
            })

            if (Option.isSome(maybeRefusal)) {
              return yield* SessionRequestFailed.make({
                operation: `${request.method} ${request.url}`,
                reason: maybeRefusal.value,
              })
            }
          }

          return HttpClientRequest.prependUrl(request, apiUrl)
        }),
      )

      // `authorized` reads the current endpoint's password into each request and holds no resource.
      const clientWith = <R>(
        transform: (
          client: typeof located,
        ) => HttpClient.HttpClient.With<HttpClientError.HttpClientError | SessionRequestFailed, R>,
      ) => HttpApiClient.makeWith(Api.Api, { httpClient: transform(located) }).pipe(Effect.provide(authorized))

      const client = yield* clientWith((plain) => plain)

      const connection = yield* SubscriptionRef.make<RemoteConnection>(RemoteConnection.Connecting())
      const ingest = yield* SubscriptionRef.make<ServerStatus>(ServerStatus.Stopped())
      const clients = yield* SubscriptionRef.make<ClientsView>({ clients: [], active: Option.none() })
      const polled = yield* SubscriptionRef.make(initialPolled)
      const interval = yield* SubscriptionRef.make(Duration.zero)
      const debuggerUpdates = yield* SubscriptionRef.make(initialDebugger)
      const tree = yield* SubscriptionRef.make(SpanTree.empty)
      const lease = yield* SubscriptionRef.make(Option.none<DebuggerDomain.LeaseToken>())

      const instance = yield* Ref.make(Option.none<Api.InstanceId>())
      const held = yield* Ref.make(Option.none<HeldTree>())
      const syncRequests = yield* Queue.sliding<Api.InstanceId>(1)
      const ready = yield* Deferred.make<void>()
      const failed = yield* Deferred.make<never, RemoteSessionIncompatible>()
      const incompatible = Deferred.await(failed)

      const rejectIncompatible = Effect.gen(function* () {
        const location = yield* Ref.get(current)

        const maybeInfo = yield* client.session.info().pipe(
          Effect.catchTags({ SessionNotReady: (notReady) => Effect.succeed(notReady.info) }),
          requested({ operation: "session.info", timeout: timings.connect }),
          Effect.tapError((error) => Effect.logDebug("Version of the incompatible session not readable", error)),
          Effect.option,
        )

        const sessionVersion = maybeInfo.pipe(
          Option.orElse(() => location.snapshot),
          Option.map((known) => known.version),
          Option.getOrElse(() => "unknown"),
        )

        yield* Deferred.fail(
          failed,
          RemoteSessionIncompatible.make({
            apiUrl: location.endpoint.apiUrl,
            sessionVersion,
            clientVersion: packageJson.version,
          }),
        )

        return yield* Effect.never
      }).pipe(Effect.withSpan("Remote.rejectIncompatible"))

      const syncing = yield* Semaphore.make(1)
      const projecting = yield* Semaphore.make(1)
      const zero = ProjectionRevision.make(0)

      const observedIngest = yield* SubscriptionRef.make<Projection<ServerStatus>>({
        revision: zero,
        value: ServerStatus.Stopped(),
      })

      const observedClients = yield* SubscriptionRef.make<Projection<ClientsView>>({
        revision: zero,
        value: { clients: [], active: Option.none() },
      })

      const observedPoller = yield* SubscriptionRef.make({
        revision: zero,
        value: { polled: initialPolled, interval: Duration.zero },
      })

      const observedDebugger = yield* SubscriptionRef.make({ revision: zero, value: initialDebugger })
      const watermarks = yield* Ref.make({ ingest: -1, clients: -1, poller: -1, debugger: -1 })

      const accept = (projection: "ingest" | "clients" | "poller" | "debugger", revision: ProjectionRevision) =>
        Ref.modify(watermarks, (latest) =>
          revision > latest[projection]
            ? ([true, { ...latest, [projection]: revision }] as const)
            : ([false, latest] as const),
        )

      const syncSpans = Effect.fnUntraced(function* (from: Api.InstanceId) {
        const maybeInstanceBefore = yield* Ref.get(instance)

        if (!Option.contains(maybeInstanceBefore, from)) {
          return
        }

        const maybeHeld = yield* Ref.get(held)

        const maybeVersion = maybeHeld.pipe(
          Option.filter((heldTree) => heldTree.instance === from),
          Option.map((heldTree) => heldTree.version),
        )

        const sync = yield* client.spans
          .tree({
            query: Option.match(maybeVersion, { onNone: () => ({}), onSome: (version) => ({ since: version }) }),
          })
          .pipe(
            Effect.catchIf(Schema.isSchemaError, () => rejectIncompatible),
            requested({ operation: "SpanStore.sync", timeout: timings.request }),
          )

        const maybeInstanceAfter = yield* Ref.get(instance)

        if (!Option.contains(maybeInstanceAfter, from)) {
          return
        }

        yield* SubscriptionRef.update(tree, (currentTree) => applied(currentTree, sync))
        yield* Ref.set(held, Option.some({ instance: from, version: sync.version }))
        yield* Deferred.succeed(ready, undefined)
      }, Semaphore.withPermit(syncing))

      yield* Queue.take(syncRequests).pipe(
        Effect.flatMap((from) =>
          syncSpans(from).pipe(
            Effect.tapError((error) =>
              Effect.logWarning("Could not refresh the session span tree; retrying automatically", error),
            ),
            Effect.retry(Schedule.min([Schedule.exponential("100 millis"), Schedule.spaced(timings.reconnect)])),
          ),
        ),
        Effect.forever,
        Effect.forkScoped,
      )

      const requestSync = (from: Api.InstanceId) => Queue.offer(syncRequests, from)

      const applyPoller = Effect.fnUntraced(function* (projection: Api.PollerProjection) {
        const newer = yield* accept("poller", projection.revision)

        if (!newer) {
          return
        }

        const next = { status: projection.metrics.status, frame: projection.metrics.frame }
        const every = Duration.millis(projection.polling.intervalMillis)

        yield* setIfChanged(interval, every)
        yield* setIfChanged(polled, next)
        yield* SubscriptionRef.set(observedPoller, {
          revision: projection.revision,
          value: { polled: next, interval: every },
        })
      })

      const applyClients = Effect.fnUntraced(function* (projection: Api.ClientsProjection) {
        const newer = yield* accept("clients", projection.revision)

        if (!newer) {
          return
        }

        const value = clientsViewOf(projection.clients)

        yield* setIfChanged(clients, value)
        yield* SubscriptionRef.set(observedClients, { revision: projection.revision, value })
      })

      const applyIngest = Effect.fnUntraced(function* (projection: Api.IngestProjection) {
        const newer = yield* accept("ingest", projection.revision)

        if (!newer) {
          return
        }

        const value = serverStatusOf(projection.ingestStatus)

        yield* setIfChanged(ingest, value)
        yield* SubscriptionRef.set(observedIngest, { revision: projection.revision, value })
      })

      const applyDebugger = Effect.fnUntraced(function* (
        revision: ProjectionRevision,
        value: DebuggerDomain.DebuggerUpdate,
      ) {
        const newer = yield* accept("debugger", revision)

        if (!newer) {
          return
        }

        yield* setIfChanged(debuggerUpdates, value)
        yield* SubscriptionRef.set(observedDebugger, { revision, value })
      })

      const acknowledged =
        <A>(apply: (value: A) => Effect.Effect<void>) =>
        (written: { readonly instanceId: Api.InstanceId; readonly projection: A }) =>
          Ref.get(instance).pipe(
            Effect.flatMap((maybeCurrentInstance) =>
              Option.contains(maybeCurrentInstance, written.instanceId) ? apply(written.projection) : Effect.void,
            ),
            Effect.uninterruptible,
            Semaphore.withPermit(projecting),
          )

      const pollingWritten = acknowledged(applyPoller)
      const resetWritten = pollingWritten
      const activeWritten = acknowledged(applyClients)
      const ingestWritten = acknowledged(applyIngest)

      const snapshotted = Effect.fnUntraced(function* (
        event: Extract<Api.SessionEvent, { readonly type: "session.snapshot" }>,
      ) {
        const maybeRefusal = access(event.info)
        const maybePreviousInstance = yield* Ref.get(instance)

        if (!Option.contains(maybePreviousInstance, event.instanceId)) {
          yield* Ref.set(watermarks, { ingest: -1, clients: -1, poller: -1, debugger: -1 })
          yield* Ref.set(instance, Option.some(event.instanceId))
        }

        yield* Ref.update(current, (location) => ({ ...location, snapshot: Option.some(event.info) }))
        yield* applyIngest({ revision: event.revisions.ingest, ingestStatus: event.info.ingestStatus })
        yield* applyClients({ revision: event.revisions.clients, clients: event.clients })
        yield* applyPoller({ revision: event.revisions.poller, polling: event.polling, metrics: event.metrics })
        yield* applyDebugger(event.revisions.debugger, {
          status: event.debugger,
          change: DebuggerDomain.DebuggerChange.cases.Started.make({}),
        })
        yield* SubscriptionRef.set(
          connection,
          RemoteConnection.Connected({
            instanceId: event.instanceId,
            version: event.info.version,
            ...Option.match(maybeRefusal, { onNone: () => ({}), onSome: (readOnly) => ({ readOnly }) }),
          }),
        )
        yield* requestSync(event.instanceId)
      })

      const received = (event: Api.SessionEvent): Effect.Effect<void> =>
        (event.type === "session.snapshot"
          ? snapshotted(event)
          : Ref.get(instance).pipe(
              Effect.flatMap((maybeCurrentInstance) =>
                !Option.contains(maybeCurrentInstance, event.instanceId)
                  ? Effect.void
                  : Api.SessionEvent.match(event, {
                      "session.snapshot": () => Effect.void,
                      "clients.updated": applyClients,
                      "metrics.frame": applyPoller,
                      "metrics.stalled": () => Effect.void,
                      "polling.updated": applyPoller,
                      "debugger.updated": (updated) =>
                        applyDebugger(updated.revision, { status: updated.debugger, change: updated.change }),
                      "spans.changed": (changed) => requestSync(changed.instanceId),
                      "ingest.status": applyIngest,
                      heartbeat: () => Effect.void,
                      "resync.required": () => Effect.void,
                    }),
              ),
            )
        ).pipe(Effect.uninterruptible, Semaphore.withPermit(projecting))

      const followed = Effect.gen(function* () {
        const maybeToken = yield* SubscriptionRef.get(lease)
        const ending = yield* Ref.make<Disconnect>(Disconnect.Ended())

        const streamClient = yield* clientWith((plain) =>
          maybeToken.pipe(
            Option.match({
              onNone: () => plain,
              onSome: (leaseToken) =>
                HttpClient.mapRequest(plain, HttpClientRequest.setHeader(LeaseHeader, leaseToken)),
            }),
            HttpClient.withScope,
          ),
        )

        const events = yield* streamClient.events
          .subscribe({ headers: { [Api.ConsumerHeader]: tuiConsumer }, query: { metrics: "complete" } })
          .pipe(
            Effect.mapError((error) => (Schema.isSchemaError(error) ? error : Cause.fail(error).pipe(failedWith))),
            Effect.timeoutOrElse({
              duration: timings.connect,
              orElse: () => Effect.fail(Disconnect.ConnectTimedOut()),
            }),
          )

        const leaseChanged = SubscriptionRef.changes(lease).pipe(
          Stream.filter((maybeLease) => !Equal.equals(maybeLease, maybeToken)),
          Stream.runHead,
          Effect.as(Option.none<Disconnect>()),
        )

        const followedEvents = events.pipe(
          Stream.mapError((error) => (Schema.isSchemaError(error) ? error : Cause.fail(error).pipe(failedWith))),
          Stream.timeoutOrElse({ duration: timings.stall, orElse: () => Stream.fail(Disconnect.Stalled()) }),
          Stream.runForEach((event) =>
            received(event).pipe(
              Effect.andThen(
                event.type === "resync.required" ? Ref.set(ending, Disconnect.ResyncRequired()) : Effect.void,
              ),
            ),
          ),
          Effect.andThen(Ref.get(ending)),
          Effect.asSome,
        )

        return yield* Effect.raceFirst(followedEvents, leaseChanged)
      }).pipe(
        Effect.scoped,
        Effect.catchIf(Schema.isSchemaError, () => rejectIncompatible),
        Effect.catch(Effect.succeedSome),
        Effect.catchDefect((defect) => Cause.die(defect).pipe(failedWith, Effect.succeedSome)),
      )

      const reconnecting = (reason: Disconnect) =>
        SubscriptionRef.modify(connection, (previous) => {
          const attempt = RemoteConnection.$is("Reconnecting")(previous) ? previous.attempt + 1 : 1
          const next = RemoteConnection.Reconnecting({ reason, attempt })

          return [next, next]
        }).pipe(
          Effect.tap(() =>
            Effect.logWarning("Session updates interrupted; reconnecting automatically").pipe(
              Effect.annotateLogs({ reason: describeDisconnect(reason) }),
            ),
          ),
          Effect.andThen(Effect.sleep(Disconnect.$is("ResyncRequired")(reason) ? Duration.zero : timings.reconnect)),
          Effect.andThen(relocate),
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.void,
              onSome: (moved) =>
                Ref.update(current, (location) =>
                  Equal.equals(location.endpoint, moved) ? location : { endpoint: moved, snapshot: Option.none() },
                ),
            }),
          ),
        )

      yield* followed.pipe(
        Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: reconnecting })),
        Effect.forever,
        Effect.forkScoped,
      )

      const readyWithin = Duration.sum(timings.connect, timings.request)

      yield* Deferred.await(ready).pipe(
        Effect.raceFirst(incompatible),
        Effect.timeoutOrElse({
          duration: readyWithin,
          orElse: () => RemoteSessionUnavailable.make({ apiUrl: endpoint.apiUrl, timeout: readyWithin }),
        }),
      )

      return RemoteSession.of({
        client,
        timings,
        connection,
        ingest,
        clients,
        polled,
        interval,
        debugger: debuggerUpdates,
        tree,
        lease,
        incompatible,
        observations: {
          ingest: SubscriptionRef.changes(observedIngest),
          clients: SubscriptionRef.changes(observedClients),
          poller: SubscriptionRef.changes(observedPoller),
          debugger: SubscriptionRef.changes(observedDebugger),
        },
        written: { polling: pollingWritten, reset: resetWritten, active: activeWritten, ingest: ingestWritten },
        syncSpans: Ref.get(instance).pipe(
          Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: syncSpans })),
        ),
      })
    }),
  )
