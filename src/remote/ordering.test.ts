import { expect } from "bun:test"
import * as Array from "effect/Array"
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"
import * as Sse from "effect/encoding/Sse"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import { CurrentSession } from "@efftui/debugger/CurrentSession.ts"
import * as DebugAuthority from "@efftui/debugger/DebugAuthority.ts"
import { DebuggeeState } from "@efftui/debugger/EffectDebugger.ts"
import * as DebuggerDomain from "@efftui/debugger/domain.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import { ClientId, ServerStatus } from "@efftui/devtools/domain.ts"
import { MetricsFrame, frameViews } from "@efftui/metrics/frame.ts"
import { MetricsPoller } from "@efftui/metrics/poller.ts"
import { PollingStatus } from "@efftui/metrics/polling.ts"
import { IngestStatus, SessionEvent } from "@efftui/server/Api.ts"
import { SessionEndpoint } from "@efftui/server/SessionEndpoint.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { checkoutSession, checkoutUrl } from "@efftui/testing/debug-session.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { connectMetricsApp, counter } from "@efftui/testing/metrics-app.ts"
import { sessionApi } from "@efftui/testing/session-api.ts"

import { RemoteConnection, RemoteSession } from "./RemoteSession.ts"
import { remoteServices } from "./layer.ts"

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer))

const first = <A>(stream: Stream.Stream<A>, accepts: (value: A) => boolean = () => true) =>
  stream.pipe(Stream.filter(accepts), Stream.runHead, Effect.flatMap(Effect.fromOption), Effect.orDie)

const controlledWith = Effect.fnUntraced(function* (
  authority: Layer.Layer<DebugAuthority.DebugAuthority> = DebugAuthority.debugAuthorityLayer,
) {
  const armed = yield* Ref.make<Option.Option<(event: SessionEvent) => boolean>>(Option.none())
  const held = yield* Queue.unbounded<SessionEvent>()
  const replay = yield* Queue.unbounded<SessionEvent>()
  const codec = Schema.toCodecJson(SessionEvent)
  const encode = Schema.encodeEffect(Schema.fromJsonString(codec))

  const http = Layer.effect(
    HttpClient.HttpClient,
    HttpClient.HttpClient.useSync((client) =>
      HttpClient.transform(client, (response, request) =>
        response.pipe(
          Effect.map((source) => {
            if (!request.url.endsWith("/api/events")) {
              return source
            }

            const incoming = source.stream.pipe(
              Stream.decodeText,
              Stream.pipeThroughChannel(Sse.decodeDataSchema(codec)),
              Stream.map((message) => message.data),
              Stream.filterEffect((event) =>
                Ref.modify(armed, (maybePredicate) =>
                  Option.exists(maybePredicate, (matches) => matches(event))
                    ? ([true, Option.none()] as const)
                    : ([false, maybePredicate] as const),
                ).pipe(
                  Effect.flatMap((capture) =>
                    capture ? Queue.offer(held, event).pipe(Effect.as(false)) : Effect.succeed(true),
                  ),
                ),
              ),
            )

            const bytes = incoming.pipe(
              Stream.merge(Stream.fromQueue(replay), { haltStrategy: "left" }),
              Stream.mapEffect((data) =>
                encode(data).pipe(
                  Effect.map((encoded) => Sse.Event.make({ event: "message", id: undefined, data: encoded })),
                ),
              ),
              Stream.pipeThroughChannel(Sse.encode()),
              Stream.encodeText,
            )

            return HttpClientResponse.fromWeb(
              request,
              new Response(Stream.toReadableStream(bytes), { status: source.status, headers: source.headers }),
            )
          }),
        ),
      ),
    ),
  ).pipe(Layer.provide(FetchHttpClient.layer))

  const parent = yield* Effect.scope
  const scope = yield* Scope.fork(parent)

  const stateHome = yield* Config.String("XDG_STATE_HOME")

  const session = yield* Layer.build(
    sessionApi({ server: { port: 0 } }, { XDG_STATE_HOME: stateHome }, undefined, authority),
  ).pipe(Scope.provide(scope))

  const endpoint = Context.get(session, SessionEndpoint)
  const clients = Context.get(session, DevToolsClients)

  yield* clients.start(0)
  const status = yield* first(clients.status, ServerStatus.$is("Listening"))

  if (!ServerStatus.$is("Listening")(status)) {
    return yield* Effect.die("Missing listening port")
  }

  for (const name of ["first", "second", "third"]) {
    yield* connectMetricsApp(status.port, [counter(name, 42)], { name })
  }

  yield* first(clients.clients, (view) => view.clients.length === 3)
  yield* first(Context.get(session, MetricsPoller).changes, (polled) => frameViews(polled.frame).length === 1)

  const located = yield* Ref.make(endpoint)

  const remote = yield* remoteServices({ endpoint, relocate: Ref.get(located).pipe(Effect.asSome) }).pipe(
    Layer.provide(http),
    Layer.build,
  )

  return {
    scope,
    move: (moved: SessionEndpoint["Service"]) => Ref.set(located, moved),
    session,
    remote,
    endpoint,
    source: Context.get(session, SessionWrites),
    writes: Context.get(remote, SessionWrites),
    projection: Context.get(remote, RemoteSession),
    hold: (predicate: (event: SessionEvent) => boolean) => Ref.set(armed, Option.some(predicate)),
    captured: Queue.take(held),
    replay: (event: SessionEvent) => Queue.offer(replay, event),
  }
})

const polling = (interval: number, maybePaused: Option.Option<boolean> = Option.none()) => ({
  interval: Option.some(Duration.millis(interval)),
  paused: maybePaused,
})

it.live("an older polling event cannot undo the acknowledged interval or pause status", () =>
  Effect.gen(function* () {
    const peer = yield* controlledWith()

    yield* peer.hold((event) => event.type === "polling.updated" && event.polling.intervalMillis === 250)
    yield* peer.source.setPolling(tuiConsumer, polling(250))
    const old = yield* peer.captured

    yield* peer.writes.setPolling(tuiConsumer, polling(500, Option.some(true)))
    const seen = yield* Queue.unbounded<Duration.Duration>()

    yield* SubscriptionRef.changes(peer.projection.interval).pipe(
      Stream.runForEach((value) => Queue.offer(seen, value)),
      Effect.forkScoped,
    )
    yield* peer.replay(old)
    yield* peer.source.setPolling(tuiConsumer, polling(750, Option.some(true)))

    const intervals = yield* Stream.fromQueue(seen).pipe(
      Stream.takeUntil(Duration.equals(Duration.millis(750))),
      Stream.runCollect,
    )

    expect(Array.map(intervals, Duration.toMillis)).toEqual([500, 750])
    const { status: currentStatus } = yield* SubscriptionRef.get(peer.projection.polled)
    expect(PollingStatus.guards.Paused(currentStatus)).toBe(true)
  }),
)

it.live("a late client-selection event cannot undo a newer acknowledged selection", () =>
  Effect.gen(function* () {
    const peer = yield* controlledWith()

    yield* peer.hold(
      (event) => event.type === "clients.updated" && Option.contains(event.clients.active, ClientId.make(2)),
    )
    yield* peer.source.selectClient(tuiConsumer, ClientId.make(2))
    const old = yield* peer.captured

    yield* peer.writes.selectClient(tuiConsumer, ClientId.make(3))
    const seen = yield* Queue.unbounded<Option.Option<ClientId>>()

    yield* SubscriptionRef.changes(peer.projection.clients).pipe(
      Stream.runForEach((view) => Queue.offer(seen, view.active)),
      Effect.forkScoped,
    )
    yield* peer.replay(old)
    yield* peer.source.selectClient(tuiConsumer, ClientId.make(1))

    const selection = yield* Stream.fromQueue(seen).pipe(
      Stream.takeUntil((maybeActive) => Option.contains(maybeActive, ClientId.make(1))),
      Stream.runCollect,
    )

    expect(selection).toEqual([Option.some(ClientId.make(3)), Option.some(ClientId.make(1))])
  }),
)

it.live("a polling acknowledgement does not discard an unseen earlier client selection", () =>
  Effect.gen(function* () {
    const peer = yield* controlledWith()

    yield* peer.hold(
      (event) => event.type === "clients.updated" && Option.contains(event.clients.active, ClientId.make(2)),
    )
    yield* peer.source.selectClient(tuiConsumer, ClientId.make(2))
    const old = yield* peer.captured

    yield* peer.writes.setPolling(tuiConsumer, polling(750))
    yield* peer.replay(old)

    const selected = yield* first(SubscriptionRef.changes(peer.projection.clients), (view) =>
      Option.contains(view.active, ClientId.make(2)),
    )

    const interval = yield* SubscriptionRef.get(peer.projection.interval)
    expect(selected.active).toEqual(Option.some(ClientId.make(2)))
    expect(interval).toEqual(Duration.millis(750))
  }),
)

it.live(
  "a held pre-reset metrics frame cannot restore the reset rows; new telemetry at the same write revision still arrives",
  () =>
    Effect.gen(function* () {
      const peer = yield* controlledWith()
      const local = Context.get(peer.session, MetricsPoller)

      yield* peer.hold((event) => event.type === "metrics.frame" && frameViews(event.metrics.frame).length === 1)
      yield* local.refresh(ClientId.make(1))
      const old = yield* peer.captured

      yield* peer.writes.resetMetrics(tuiConsumer)
      const seen = yield* Queue.unbounded<{ readonly interval: Duration.Duration; readonly rows: number }>()

      yield* peer.projection.observations.poller.pipe(
        Stream.runForEach((observed) =>
          Queue.offer(seen, {
            interval: observed.value.interval,
            rows: frameViews(observed.value.polled.frame).length,
          }),
        ),
        Effect.forkScoped,
      )
      yield* peer.replay(old)
      yield* peer.source.setPolling(tuiConsumer, polling(750))

      const frames = yield* Stream.fromQueue(seen).pipe(
        Stream.takeUntil((shown) => Duration.equals(shown.interval, Duration.millis(750))),
        Stream.runCollect,
      )

      expect(Array.map(frames, (shown) => shown.rows)).toEqual([0, 0])
      yield* peer.writes.setPolling(tuiConsumer, { interval: Option.none(), paused: Option.some(false) })
      const { revision } = yield* peer.source.current

      const next = yield* first(
        SubscriptionRef.changes(peer.projection.polled),
        (polled) => frameViews(polled.frame).length === 1,
      )

      expect(frameViews(next.frame)[0]?.headline).toBe("42")
      const sample = MetricsFrame.match(next.frame, { Empty: () => 0, Observed: (observed) => observed.sampleId })

      yield* local.refresh(ClientId.make(1))

      const later = yield* first(SubscriptionRef.changes(peer.projection.polled), (polled) =>
        MetricsFrame.match(polled.frame, { Empty: () => false, Observed: (observed) => observed.sampleId > sample }),
      )

      expect(frameViews(later.frame)[0]?.headline).toBe("42")
      const { revision: currentRevision } = yield* peer.source.current
      expect(currentRevision).toBe(revision)
    }),
)

it.live("an older ingest event cannot replace a newer server-write acknowledgement", () =>
  Effect.gen(function* () {
    const peer = yield* controlledWith()

    yield* peer.hold((event) => event.type === "ingest.status" && IngestStatus.guards.Stopped(event.ingestStatus))
    yield* peer.source.stopServer(tuiConsumer)
    const old = yield* peer.captured

    yield* peer.writes.startServer(tuiConsumer)
    const seen = yield* Queue.unbounded<{ readonly revision: number; readonly value: ServerStatus }>()

    yield* peer.projection.observations.ingest.pipe(
      Stream.runForEach((status) => Queue.offer(seen, status)),
      Effect.forkScoped,
    )
    yield* peer.replay(old)
    yield* peer.source.stopServer(tuiConsumer)

    const stopped = yield* first(Context.get(peer.session, DevToolsClients).observations.status, (observed) =>
      ServerStatus.$is("Stopped")(observed.value),
    )

    const statuses = yield* Stream.fromQueue(seen).pipe(
      Stream.takeUntil((observed) => observed.revision === stopped.revision),
      Stream.runCollect,
    )

    expect(Array.map(statuses, (observed) => ServerStatus.$is("Listening")(observed.value))).toEqual([true, false])
    expect(Array.map(statuses, (observed) => ServerStatus.$is("Stopped")(observed.value))).toEqual([false, true])
  }),
)

it.live("a reconnect snapshot held before a newer write cannot roll back that write", () =>
  Effect.gen(function* () {
    const peer = yield* controlledWith()

    yield* peer.writes.setPolling(tuiConsumer, polling(250))
    yield* peer.hold((event) => event.type === "session.snapshot")
    yield* SubscriptionRef.set(peer.projection.lease, Option.some(DebuggerDomain.LeaseToken.make("reconnect-probe")))
    const old = yield* peer.captured

    yield* peer.writes.setPolling(tuiConsumer, polling(500))
    const seen = yield* Queue.unbounded<Duration.Duration>()

    yield* SubscriptionRef.changes(peer.projection.interval).pipe(
      Stream.runForEach((value) => Queue.offer(seen, value)),
      Effect.forkScoped,
    )
    yield* peer.replay(old)
    yield* peer.source.setPolling(tuiConsumer, polling(750))

    const intervals = yield* Stream.fromQueue(seen).pipe(
      Stream.takeUntil(Duration.equals(Duration.millis(750))),
      Stream.runCollect,
    )

    expect(Array.map(intervals, Duration.toMillis)).toEqual([500, 750])
  }),
)

for (const generation of ["pause", "attachment"] as const) {
  it.live(`an old debugger ${generation} cannot replace the current generation`, () =>
    Effect.gen(function* () {
      const backend = yield* SubscriptionRef.make<DebuggeeState>(DebuggeeState.Running())

      const authorityLayer = DebugAuthority.debugAuthorityWithoutDependenciesLayer.pipe(
        Layer.provide([
          BunCrypto.layer,
          Layer.succeed(CurrentSession, {
            attach: Effect.fn("CurrentSession.attach")(() =>
              Effect.succeed({ ...checkoutSession, state: SubscriptionRef.changes(backend) }),
            ),
            detach: Effect.void,
          }),
        ]),
      )

      const peer = yield* controlledWith(authorityLayer)
      const authority = Context.get(peer.session, DebugAuthority.DebugAuthority)
      const firstAttachment = yield* authority.attach({ consumer: tuiConsumer, lease: Option.none(), url: checkoutUrl })

      yield* first(SubscriptionRef.changes(peer.projection.debugger), (update) =>
        DebuggerDomain.DebuggerState.guards.Running(update.status.state),
      )

      if (generation === "pause") {
        yield* peer.hold((event) => event.type === "debugger.updated" && event.debugger.pauseGeneration === 1)
        yield* SubscriptionRef.set(backend, DebuggeeState.Paused({ reason: "first", location: Option.none() }))
      } else {
        yield* peer.hold(
          (event) =>
            event.type === "debugger.updated" && DebuggerDomain.DebuggerState.guards.Detached(event.debugger.state),
        )
        yield* authority.detach(Option.some(firstAttachment.lease))
      }

      const old = yield* peer.captured

      if (generation === "pause") {
        yield* SubscriptionRef.set(backend, DebuggeeState.Running())
        yield* first(authority.changes, (update) => DebuggerDomain.DebuggerState.guards.Running(update.status.state))
        yield* SubscriptionRef.set(backend, DebuggeeState.Paused({ reason: "second", location: Option.none() }))
      } else {
        yield* authority.attach({ consumer: tuiConsumer, lease: Option.none(), url: checkoutUrl })
      }

      const numberOf = (update: DebuggerDomain.DebuggerUpdate): number =>
        generation === "pause" ? update.status.pauseGeneration : update.status.attachmentGeneration

      yield* first(SubscriptionRef.changes(peer.projection.debugger), (update) => numberOf(update) === 2)
      const seen = yield* Queue.unbounded<DebuggerDomain.DebuggerUpdate>()

      yield* SubscriptionRef.changes(peer.projection.debugger).pipe(
        Stream.runForEach((update) => Queue.offer(seen, update)),
        Effect.forkScoped,
      )
      yield* peer.replay(old)
      yield* authority.setAgentControl({ by: tuiConsumer, enabled: true })

      const updates = yield* Stream.fromQueue(seen).pipe(
        Stream.takeUntil((update) => update.status.agentControl),
        Stream.runCollect,
      )

      const earliest = yield* Array.head(updates).pipe(Effect.fromOption)

      expect(Array.map(updates, numberOf)).toEqual([2, 2])
      expect(DebuggerDomain.DebuggerState.guards.Detached(earliest.status.state)).toBe(false)
    }),
  )
}

it.live("a replacement instance resets all projection ordering and ignores the old instance's events", () =>
  Effect.gen(function* () {
    const peer = yield* controlledWith()

    yield* peer.writes.setPolling(tuiConsumer, polling(750))
    yield* peer.hold((event) => event.type === "polling.updated" && event.polling.intervalMillis === 9000)
    yield* peer.source.setPolling(tuiConsumer, polling(9000))
    const old = yield* peer.captured

    const stateHome = yield* Config.String("XDG_STATE_HOME")

    const next = yield* Layer.build(sessionApi({ server: { port: 0 } }, { XDG_STATE_HOME: stateHome }))

    const endpoint = Context.get(next, SessionEndpoint)

    yield* peer.move(endpoint)
    yield* Scope.close(peer.scope, Exit.void)
    yield* first(
      SubscriptionRef.changes(peer.projection.connection),
      (connection) => RemoteConnection.$is("Connected")(connection) && connection.instanceId === endpoint.id,
    )
    const interval = yield* SubscriptionRef.get(peer.projection.interval)
    expect(interval).toEqual(Duration.millis(500))
    const { active: maybeCurrentActive } = yield* SubscriptionRef.get(peer.projection.clients)
    expect(maybeCurrentActive).toEqual(Option.none())
    const { frame } = yield* SubscriptionRef.get(peer.projection.polled)
    expect(frameViews(frame)).toEqual([])

    const seen = yield* Queue.unbounded<Duration.Duration>()

    yield* SubscriptionRef.changes(peer.projection.interval).pipe(
      Stream.runForEach((value) => Queue.offer(seen, value)),
      Effect.forkScoped,
    )
    yield* peer.replay(old)
    yield* Context.get(next, SessionWrites).setPolling(tuiConsumer, polling(250))

    const intervals = yield* Stream.fromQueue(seen).pipe(
      Stream.takeUntil(Duration.equals(Duration.millis(250))),
      Stream.runCollect,
    )

    expect(Array.map(intervals, Duration.toMillis)).toEqual([500, 250])
  }),
)
