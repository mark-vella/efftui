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

import {
  AttachmentGeneration,
  DebuggerChange,
  DebuggerState,
  LeaseGeneration,
  PauseGeneration,
} from "@efftui/debugger/domain.ts"
import type { DebuggerUpdate, LeaseToken } from "@efftui/debugger/domain.ts"
import { ServerStatus } from "@efftui/devtools/domain.ts"
import type { ClientsView } from "@efftui/devtools/domain.ts"
import { emptyFrame, SelectionGeneration } from "@efftui/metrics/frame.ts"
import { PollingStatus } from "@efftui/metrics/polling.ts"
import type { PolledMetrics } from "@efftui/metrics/polling.ts"
import {
  Api,
  Authorization,
  IngestStatus,
  ConsumerHeader,
  SessionEvent,
  SpanTreeSync,
  OriginForbidden,
  UnauthorizedError,
} from "@efftui/server/Api.ts"
import type {
  ClientsPage,
  SessionInfo,
  InstanceId,
  PollerProjection,
  ClientsProjection,
  IngestProjection,
  SpanTreeVersion,
} from "@efftui/server/Api.ts"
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
export type RemoteAccess = (info: SessionInfo) => Option.Option<SessionNotAdopted>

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
  Failed: ({ message }) => message,
})

/**
 * The event stream to the session. `Connected` once its snapshot is applied, with the efftui version the session runs;
 * `Reconnecting` names why the last connection ended and counts the attempts since the session last answered.
 */
export type RemoteConnection = Data.TaggedEnum<{
  Connecting: {}
  Connected: { readonly instanceId: InstanceId; readonly version: string; readonly readOnly?: SessionNotAdopted }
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

export type SessionClient = HttpApiClient.ForApi<typeof Api, SessionRequestFailed>

type Transport =
  | HttpClientError.HttpClientError
  | Schema.SchemaError
  | UnauthorizedError
  | OriginForbidden
  | Cause.TimeoutError

const isRefused = Schema.is(Schema.Union([UnauthorizedError, OriginForbidden]))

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
  (operation: string, timeout: Duration.Duration) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.timeout(timeout),
      Effect.catchIf(isTransport, (cause) =>
        Effect.fail(
          SessionRequestFailed.make({
            operation,
            reason: transportReason(cause),
          }),
        ),
      ),
      Effect.withSpan(`Remote.${operation}`),
    )

const firstMessage = (cause: Cause.Cause<unknown>) =>
  Option.match(Array.head(Cause.prettyErrors(cause)), {
    onNone: () => "the session connection failed",
    onSome: ({ message }) => message,
  })

export const serverStatusOf = IngestStatus.match({
  Stopped: (): ServerStatus => ServerStatus.Stopped(),
  Starting: ({ port }): ServerStatus => ServerStatus.Starting({ port }),
  Listening: ({ port }): ServerStatus => ServerStatus.Listening({ port }),
  Failed: ({ port, reason }): ServerStatus =>
    ServerStatus.Failed({ port, cause: Cause.fail(socketServerError(reason)) }),
})

const clientsViewOf = ({ clients, active }: ClientsPage): ClientsView => ({ clients, active })

const setIfChanged = <A>(ref: SubscriptionRef.SubscriptionRef<A>, next: A) =>
  SubscriptionRef.updateSome(ref, (current) => (Equal.equals(current, next) ? Option.none() : Option.some(next)))

const applied = (tree: SpanTree.SpanTree, sync: SpanTreeSync): SpanTree.SpanTree =>
  SpanTree.restoreParents(
    SpanTreeSync.match(sync, {
      Full: (full) => full.tree,
      Changed: (changed) => ({
        ...changed.tree,
        nodes: HashMap.union(HashMap.removeMany(tree.nodes, changed.removed), changed.tree.nodes),
      }),
    }),
  )

type HeldTree = { readonly instance: InstanceId; readonly version: SpanTreeVersion }

const initialPolled: PolledMetrics = {
  status: PollingStatus.cases.Idle.make({}),
  frame: emptyFrame(Option.none(), SelectionGeneration.make(0)),
}

const initialDebugger: DebuggerUpdate = {
  status: {
    state: DebuggerState.cases.Detached.make({}),
    attachmentGeneration: AttachmentGeneration.make(0),
    pauseGeneration: PauseGeneration.make(0),
    leaseGeneration: Option.some(LeaseGeneration.make(0)),
    authorityId: Option.none(),
    controller: Option.none(),
    agentControl: false,
    agentControlSetBy: Option.none(),
  },
  change: DebuggerChange.cases.Started.make({}),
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
    readonly debugger: SubscriptionRef.SubscriptionRef<DebuggerUpdate>
    readonly tree: SubscriptionRef.SubscriptionRef<SpanTree.SpanTree>
    readonly lease: SubscriptionRef.SubscriptionRef<Option.Option<LeaseToken>>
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
      readonly debugger: Stream.Stream<Projection<DebuggerUpdate>>
    }
    /** Acknowledged writes are applied before returning, so callers read their own write immediately. */
    readonly written: {
      readonly polling: (written: {
        readonly instanceId: InstanceId
        readonly projection: PollerProjection
      }) => Effect.Effect<void>
      readonly reset: (written: {
        readonly instanceId: InstanceId
        readonly projection: PollerProjection
      }) => Effect.Effect<void>
      readonly active: (written: {
        readonly instanceId: InstanceId
        readonly projection: ClientsProjection
      }) => Effect.Effect<void>
      readonly ingest: (written: {
        readonly instanceId: InstanceId
        readonly projection: IngestProjection
      }) => Effect.Effect<void>
    }
  }
>()("efftui/remote/RemoteSession") {
  static readonly layer = (
    endpoint: RemoteEndpoint,
    relocate: Relocate = Effect.succeedNone,
    access: RemoteAccess = () => Option.none(),
  ) =>
    Layer.effect(
      RemoteSession,
      Effect.gen(function* () {
        const timings = yield* RemoteTimings
        const http = yield* HttpClient.HttpClient
        const current = yield* Ref.make({ endpoint, snapshot: Option.none<SessionInfo>() })

        const authorized = HttpApiMiddleware.layerClient(Authorization, ({ next, request }) =>
          Ref.get(current).pipe(
            Effect.flatMap(({ endpoint: { password } }) =>
              next(HttpClientRequest.basicAuth(request, Username, Redacted.value(password))),
            ),
          ),
        )

        const located = HttpClient.mapRequestEffect(
          http,
          Effect.fnUntraced(function* (request) {
            const {
              endpoint: { apiUrl },
              snapshot,
            } = yield* Ref.get(current)

            const read =
              request.method === "GET" ||
              request.method === "HEAD" ||
              (request.method === "POST" && request.url === "/api/metrics/refresh")

            if (!read) {
              const refusal = Option.match(snapshot, {
                onNone: () => Option.some<SessionRequestFailed["reason"]>("Unavailable"),
                onSome: access,
              })

              if (Option.isSome(refusal)) {
                return yield* SessionRequestFailed.make({
                  operation: `${request.method} ${request.url}`,
                  reason: refusal.value,
                })
              }
            }

            return HttpClientRequest.prependUrl(request, apiUrl)
          }),
        )

        const clientWith = <R>(
          transform: (
            client: typeof located,
          ) => HttpClient.HttpClient.With<HttpClientError.HttpClientError | SessionRequestFailed, R>,
        ) => HttpApiClient.makeWith(Api, { httpClient: transform(located) }).pipe(Effect.provide(authorized))

        const client = yield* clientWith((plain) => plain)

        const connection = yield* SubscriptionRef.make<RemoteConnection>(RemoteConnection.Connecting())
        const ingest = yield* SubscriptionRef.make<ServerStatus>(ServerStatus.Stopped())
        const clients = yield* SubscriptionRef.make<ClientsView>({ clients: [], active: Option.none() })
        const polled = yield* SubscriptionRef.make(initialPolled)
        const interval = yield* SubscriptionRef.make(Duration.zero)
        const debuggerUpdates = yield* SubscriptionRef.make(initialDebugger)
        const tree = yield* SubscriptionRef.make(SpanTree.empty)
        const lease = yield* SubscriptionRef.make(Option.none<LeaseToken>())

        const instance = yield* Ref.make(Option.none<InstanceId>())
        const held = yield* Ref.make(Option.none<HeldTree>())
        const syncRequests = yield* Queue.sliding<InstanceId>(1)
        const ready = yield* Deferred.make<void>()
        const failed = yield* Deferred.make<never, RemoteSessionIncompatible>()
        const incompatible = Deferred.await(failed)

        const rejectIncompatible = Effect.gen(function* () {
          const location = yield* Ref.get(current)

          const info = yield* client.session.info().pipe(
            Effect.catchTag("SessionNotReady", (notReady) => Effect.succeed(notReady.info)),
            requested("session.info", timings.connect),
            Effect.option,
          )

          const sessionVersion = Option.match(
            Option.orElse(info, () => location.snapshot),
            {
              onNone: () => "unknown",
              onSome: ({ version }) => version,
            },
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

        const accept = Effect.fnUntraced(function* (
          projection: "ingest" | "clients" | "poller" | "debugger",
          revision: ProjectionRevision,
        ) {
          return yield* Ref.modify(watermarks, (latest) =>
            revision > latest[projection]
              ? ([true, { ...latest, [projection]: revision }] as const)
              : ([false, latest] as const),
          )
        })

        const syncSpans = Effect.fnUntraced(function* (from: InstanceId) {
          if (!Option.contains(yield* Ref.get(instance), from)) {
            return
          }

          const kept = yield* Ref.get(held)

          const since = Option.flatMap(kept, (heldTree) =>
            heldTree.instance === from ? Option.some(heldTree.version) : Option.none(),
          )

          const sync = yield* client.spans
            .tree({ query: Option.match(since, { onNone: () => ({}), onSome: (version) => ({ since: version }) }) })
            .pipe(
              Effect.catchIf(Schema.isSchemaError, () => rejectIncompatible),
              requested("SpanStore.sync", timings.request),
            )

          if (!Option.contains(yield* Ref.get(instance), from)) {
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

        const requestSync = (from: InstanceId) => Queue.offer(syncRequests, from)

        const applyPoller = Effect.fnUntraced(function* ({ revision, polling, metrics }: PollerProjection) {
          const newer = yield* accept("poller", revision)

          if (!newer) {
            return
          }

          const next = { status: metrics.status, frame: metrics.frame }
          const every = Duration.millis(polling.intervalMillis)

          yield* setIfChanged(interval, every)
          yield* setIfChanged(polled, next)
          yield* SubscriptionRef.set(observedPoller, { revision, value: { polled: next, interval: every } })
        })

        const applyClients = Effect.fnUntraced(function* (projection: ClientsProjection) {
          const newer = yield* accept("clients", projection.revision)

          if (!newer) {
            return
          }

          const value = clientsViewOf(projection.clients)

          yield* setIfChanged(clients, value)
          yield* SubscriptionRef.set(observedClients, { revision: projection.revision, value })
        })

        const applyIngest = Effect.fnUntraced(function* (projection: IngestProjection) {
          const newer = yield* accept("ingest", projection.revision)

          if (!newer) {
            return
          }

          const value = serverStatusOf(projection.ingestStatus)

          yield* setIfChanged(ingest, value)
          yield* SubscriptionRef.set(observedIngest, { revision: projection.revision, value })
        })

        const applyDebugger = Effect.fnUntraced(function* (revision: ProjectionRevision, value: DebuggerUpdate) {
          const newer = yield* accept("debugger", revision)

          if (!newer) {
            return
          }

          yield* setIfChanged(debuggerUpdates, value)
          yield* SubscriptionRef.set(observedDebugger, { revision, value })
        })

        const acknowledged =
          <A>(apply: (value: A) => Effect.Effect<void>) =>
          (written: { readonly instanceId: InstanceId; readonly projection: A }) =>
            Ref.get(instance).pipe(
              Effect.flatMap((currentInstance) =>
                Option.contains(currentInstance, written.instanceId) ? apply(written.projection) : Effect.void,
              ),
              Effect.uninterruptible,
              Semaphore.withPermit(projecting),
            )

        const pollingWritten = acknowledged(applyPoller)
        const resetWritten = pollingWritten
        const activeWritten = acknowledged(applyClients)
        const ingestWritten = acknowledged(applyIngest)

        const snapshotted = Effect.fnUntraced(function* (
          event: Extract<SessionEvent, { readonly type: "session.snapshot" }>,
        ) {
          const refused = access(event.info)
          const previous = yield* Ref.get(instance)

          if (!Option.contains(previous, event.instanceId)) {
            yield* Ref.set(watermarks, { ingest: -1, clients: -1, poller: -1, debugger: -1 })
            yield* Ref.set(instance, Option.some(event.instanceId))
          }

          yield* Ref.update(current, (location) => ({ ...location, snapshot: Option.some(event.info) }))
          yield* applyIngest({ revision: event.revisions.ingest, ingestStatus: event.info.ingestStatus })
          yield* applyClients({ revision: event.revisions.clients, clients: event.clients })
          yield* applyPoller({ revision: event.revisions.poller, polling: event.polling, metrics: event.metrics })
          yield* applyDebugger(event.revisions.debugger, {
            status: event.debugger,
            change: DebuggerChange.cases.Started.make({}),
          })
          yield* SubscriptionRef.set(
            connection,
            RemoteConnection.Connected({
              instanceId: event.instanceId,
              version: event.info.version,
              ...Option.match(refused, { onNone: () => ({}), onSome: (readOnly) => ({ readOnly }) }),
            }),
          )
          yield* requestSync(event.instanceId)
        })

        const received = (event: SessionEvent): Effect.Effect<void> =>
          (event.type === "session.snapshot"
            ? snapshotted(event)
            : Ref.get(instance).pipe(
                Effect.flatMap((currentInstance) =>
                  !Option.contains(currentInstance, event.instanceId)
                    ? Effect.void
                    : SessionEvent.match(event, {
                        "session.snapshot": () => Effect.void,
                        "clients.updated": applyClients,
                        "metrics.frame": applyPoller,
                        "metrics.stalled": () => Effect.void,
                        "polling.updated": applyPoller,
                        "debugger.updated": (updated) =>
                          applyDebugger(updated.revision, { status: updated.debugger, change: updated.change }),
                        "spans.changed": ({ instanceId }) => requestSync(instanceId),
                        "ingest.status": applyIngest,
                        heartbeat: () => Effect.void,
                        "resync.required": () => Effect.void,
                      }),
                ),
              )
          ).pipe(Effect.uninterruptible, Semaphore.withPermit(projecting))

        const followed = Effect.gen(function* () {
          const token = yield* SubscriptionRef.get(lease)
          const ending = yield* Ref.make<Disconnect>(Disconnect.Ended())

          const streamClient = yield* clientWith((plain) =>
            HttpClient.withScope(
              Option.match(token, {
                onNone: () => plain,
                onSome: (leaseToken) =>
                  HttpClient.mapRequest(plain, HttpClientRequest.setHeader(LeaseHeader, leaseToken)),
              }),
            ),
          )

          const events = yield* streamClient.events
            .subscribe({ headers: { [ConsumerHeader]: tuiConsumer }, query: { metrics: "complete" } })
            .pipe(
              Effect.mapError((error) =>
                Schema.isSchemaError(error) ? error : Disconnect.Failed({ message: firstMessage(Cause.fail(error)) }),
              ),
              Effect.timeoutOrElse({
                duration: timings.connect,
                orElse: () => Effect.fail(Disconnect.ConnectTimedOut()),
              }),
            )

          const leaseChanged = SubscriptionRef.changes(lease).pipe(
            Stream.filter((next) => !Equal.equals(next, token)),
            Stream.runHead,
            Effect.as(Option.none<Disconnect>()),
          )

          const followedEvents = events.pipe(
            Stream.mapError((error) =>
              Schema.isSchemaError(error) ? error : Disconnect.Failed({ message: firstMessage(Cause.fail(error)) }),
            ),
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
          Effect.catch((error) => Effect.succeedSome(error)),
          Effect.catchDefect((defect) =>
            Effect.succeedSome(Disconnect.Failed({ message: firstMessage(Cause.die(defect)) })),
          ),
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
            orElse: () => Effect.fail(RemoteSessionUnavailable.make({ apiUrl: endpoint.apiUrl, timeout: readyWithin })),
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
}
