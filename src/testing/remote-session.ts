import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"
import * as FetchHttpClient from "effect/http/FetchHttpClient"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import type { SessionSettings } from "@efftui/config/SessionConfig.ts"
import { DebugAuthority, debugAuthorityLayer } from "@efftui/debugger/DebugAuthority.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import type { Telemetry } from "@efftui/devtools/domain.ts"
import { MetricsPoller } from "@efftui/metrics/poller.ts"
import * as RemoteSession from "@efftui/remote/RemoteSession.ts"
import { remoteServices } from "@efftui/remote/layer.ts"
import { SessionEndpoint } from "@efftui/server/SessionEndpoint.ts"
import { EventSubscriberCapacity, HeartbeatInterval } from "@efftui/server/events.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { SpanStore, spanStoreLayer } from "@efftui/tracer/SpanStore.ts"

import * as AppLayers from "./app-layer.ts"
import { sessionApi } from "./session-api.ts"

/** The services of the session a remote layer reads, as they are inside the session process. */
export class InSession extends Context.Service<
  InSession,
  {
    readonly endpoint: SessionEndpoint["Service"]
    readonly clients: DevToolsClients["Service"]
    readonly spans: SpanStore["Service"]
    readonly poller: MetricsPoller["Service"]
    readonly authority: DebugAuthority["Service"]
    readonly writes: SessionWrites["Service"]
  }
>()("@markvella/efftui/testing/remote-session/InSession") {}

type Tuning = {
  /** How far an event reader may fall behind in the session; its default when absent. */
  readonly capacity?: number | undefined
  /** The session's heartbeat interval; its default when absent. */
  readonly heartbeat?: Duration.Duration | undefined
  /** The remote layer's timings; the defaults when absent. */
  readonly timings?: RemoteSession.RemoteTimings | undefined
}

/**
 * A real session, its API on an ephemeral port and its state in a fresh directory, configured by `settings`, and the
 * collection services read back from it through the remote layer, with the session's own services as `InSession`. Its
 * debugger authority is `authority`, by default the real one. The session keeps real time even under `TestClock`, as a
 * session through HTTP in the same test process does.
 */
export const remoteOverSession = (
  ...[settings = {}, authority = debugAuthorityLayer, { capacity, heartbeat, timings } = {}]: [
    settings?: typeof SessionSettings.Encoded,
    authority?: Layer.Layer<DebugAuthority>,
    tuning?: Tuning,
  ]
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const stateHome = yield* fs.makeTempDirectoryScoped({ prefix: "efftui-remote-" })

      const context = yield* Layer.build(
        sessionApi(settings, { XDG_STATE_HOME: stateHome }, undefined, authority),
      ).pipe(
        Effect.provideService(Clock.Clock, Clock.Clock.defaultValue()),
        capacity === undefined ? Function.identity : Effect.provideService(EventSubscriberCapacity, capacity),
        heartbeat === undefined ? Function.identity : Effect.provideService(HeartbeatInterval, heartbeat),
      )

      const endpoint = Context.get(context, SessionEndpoint)

      const session = InSession.of({
        endpoint,
        clients: Context.get(context, DevToolsClients),
        spans: Context.get(context, SpanStore),
        poller: Context.get(context, MetricsPoller),
        authority: Context.get(context, DebugAuthority),
        writes: Context.get(context, SessionWrites),
      })

      return remoteServices({ endpoint: { apiUrl: endpoint.apiUrl, password: endpoint.password } }).pipe(
        Layer.provideMerge(Layer.succeed(InSession, session)),
        Layer.provide(timings === undefined ? Layer.empty : Layer.succeed(RemoteSession.RemoteTimings, timings)),
        Layer.provide(FetchHttpClient.layer),
      )
    }),
  ).pipe(Layer.provide([BunServices.layer, BunCrypto.layer]))

/**
 * A real session read through the remote layer, as `remoteOverSession`, with `authority` as its debugger authority.
 * `replace` starts another real session, runs `prepare` on its authority, closes the first and returns once the remote
 * layer follows to the new one, as a client does when its session is started again elsewhere.
 */
export const replaceableSession = Effect.fnUntraced(function* (authority: Layer.Layer<DebugAuthority>) {
  const started = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const stateHome = yield* fs.makeTempDirectoryScoped({ prefix: "efftui-replaceable-" })

    return yield* Layer.build(sessionApi({ server: { port: 0 } }, { XDG_STATE_HOME: stateHome }, undefined, authority))
  }).pipe(Effect.provide([BunServices.layer, BunCrypto.layer]))

  const outer = yield* Effect.scope
  const firstScope = yield* Scope.fork(outer)
  const firstSession = yield* started.pipe(Scope.provide(firstScope))
  const first = Context.get(firstSession, SessionEndpoint)
  const endpoint = { apiUrl: first.apiUrl, password: first.password }
  const located = yield* Ref.make(endpoint)

  const remote = yield* Layer.build(
    remoteServices({ endpoint, relocate: Ref.get(located).pipe(Effect.asSome) }).pipe(
      Layer.provide(
        Layer.succeed(RemoteSession.RemoteTimings, {
          ...RemoteSession.RemoteTimings.defaultValue(),
          reconnect: Duration.millis(50),
        }),
      ),
      Layer.provide(FetchHttpClient.layer),
    ),
  )

  const replace = Effect.fnUntraced(function* <A, E>(
    prepare: (authority: DebugAuthority["Service"]) => Effect.Effect<A, E>,
  ) {
    const next = yield* started.pipe(Scope.provide(outer))
    const moved = Context.get(next, SessionEndpoint)
    const prepared = yield* prepare(Context.get(next, DebugAuthority))

    yield* Ref.set(located, { apiUrl: moved.apiUrl, password: moved.password })
    yield* Scope.close(firstScope, Exit.void)
    yield* SubscriptionRef.changes(Context.get(remote, RemoteSession.RemoteSession).connection).pipe(
      Stream.filter(
        (connection) =>
          RemoteSession.RemoteConnection.$is("Connected")(connection) && connection.instanceId === moved.id,
      ),
      Stream.runHead,
      Effect.timeout("5 seconds"),
    )

    return prepared
  })

  return { remote, replace }
})

/** Hands a batch of telemetry to the span store in order and returns once the store's readers can see all of it. */
export class SpanFeed extends Context.Service<
  SpanFeed,
  { readonly ingestAll: (telemetry: ReadonlyArray<Telemetry>) => Effect.Effect<void> }
>()("@markvella/efftui/testing/remote-session/SpanFeed") {}

const inProcessSpanFeed = SpanStore.use((store) =>
  Effect.succeed(
    SpanFeed.of({
      ingestAll: Effect.fn("SpanFeed.ingestAll")((telemetry) =>
        Effect.forEach(telemetry, store.ingest, { concurrency: 1, discard: true }),
      ),
    }),
  ),
).pipe(Layer.effect(SpanFeed), Layer.provideMerge(spanStoreLayer))

/**
 * The span store a remote layer reads from a real session. `ingest` hands the telemetry to the session and returns
 * once this client has read the change, as the in-process `ingest` returns with the change applied. `SpanFeed` hands
 * the whole batch to the session before this client reads it once, as a client reads a burst.
 */
export const remoteSpanStore = Layer.mergeAll(
  Layer.effect(
    SpanStore,
    Effect.gen(function* () {
      const remote = yield* SpanStore
      const session = yield* InSession
      const { syncSpans } = yield* RemoteSession.RemoteSession

      return SpanStore.of({
        ...remote,
        ingest: Effect.fn("SpanStore.ingest")((telemetry) =>
          session.spans.ingest(telemetry).pipe(Effect.andThen(syncSpans), Effect.orDie),
        ),
      })
    }),
  ),
  Layer.effect(
    SpanFeed,
    Effect.gen(function* () {
      const session = yield* InSession
      const { syncSpans } = yield* RemoteSession.RemoteSession

      return SpanFeed.of({
        ingestAll: Effect.fn("SpanFeed.ingestAll")((telemetry) =>
          Effect.forEach(telemetry, session.spans.ingest, { concurrency: 1, discard: true }).pipe(
            Effect.andThen(syncSpans),
            Effect.orDie,
          ),
        ),
      })
    }),
  ),
).pipe(Layer.provide(remoteOverSession()))

export const spanStores = [
  { where: "in-process", layer: inProcessSpanFeed },
  { where: "remote", layer: remoteSpanStore },
] as const

/** `appLayerOn(port)`, with its collection services read from a session through HTTP in the same test process on `port`. */
export const remoteAppLayerOn = (port: number) =>
  AppLayers.remoteAppLayerWith(
    remoteOverSession({ server: { port } }),
    AppLayers.appConfigTestLayer({ server: { port } }),
  )

export const appLayers = [
  { where: "in-process", layer: AppLayers.appLayerOn(0) },
  { where: "remote", layer: remoteAppLayerOn(0) },
] as const

/**
 * `appLayerOn` for the app's process, and its remote counterpart. `collectsHere` says whether the test's process is the
 * one collecting, so its logs and the listener's own error text are the test's to read.
 */
export const appLayersOn = [
  { where: "in-process", on: AppLayers.appLayerOn, collectsHere: true },
  { where: "remote", on: remoteAppLayerOn, collectsHere: false },
] as const
