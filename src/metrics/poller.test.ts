import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Fiber from "effect/Fiber"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import type * as Predicate from "effect/Predicate"
import * as PubSub from "effect/PubSub"
import * as Queue from "effect/Queue"
import * as Record from "effect/Record"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"
import * as DevTools from "effect/devtools/DevTools"
import * as DevToolsSchema from "effect/devtools/DevToolsSchema"
import * as TestClock from "effect/testing/TestClock"

import { demo } from "@efftui/demo/program.ts"
import { DevToolsClients, devToolsClientsLayer } from "@efftui/devtools/clients.ts"
import * as Domain from "@efftui/devtools/domain.ts"
import { it, testEffect } from "@efftui/testing/effect-test.ts"
import { connectMetricsApp, counter } from "@efftui/testing/metrics-app.ts"

import { InvalidPollInterval } from "./error.ts"
import * as Frame from "./frame.ts"
import { SeriesHistory } from "./history.ts"
import type { MetricHistory } from "./history.ts"
import { seriesKey } from "./metric-view.ts"
import type { MetricView } from "./metric-view.ts"
import * as Poller from "./poller.ts"
import { PollingStatus } from "./polling.ts"
import type { PolledMetrics } from "./polling.ts"

const isInvalidPollInterval = Schema.is(InvalidPollInterval)

const tracerLogs = Logger.layer([Logger.tracerLogger])

const itWithClients = testEffect(
  Poller.metricsPollerLayer.pipe(Layer.provideMerge(devToolsClientsLayer), Layer.provideMerge(tracerLogs)),
)

const itWithRequestTimeout = testEffect(
  Poller.metricsPollerLayer.pipe(
    Layer.provide(Layer.succeed(Poller.MetricsRequestTimeout, Duration.millis(200))),
    Layer.provideMerge(devToolsClientsLayer),
    Layer.provideMerge(tracerLogs),
  ),
)

const itPollingOnce = testEffect(
  Poller.metricsPollerLayer.pipe(
    Layer.provide(Layer.succeed(Poller.MetricsRequestTimeout, Duration.millis(100))),
    Layer.provide(Layer.succeed(Poller.InitialPollInterval, Duration.hours(1))),
    Layer.provideMerge(devToolsClientsLayer),
    Layer.provideMerge(tracerLogs),
  ),
)

function firstWhere<A, B extends A>(stream: Stream.Stream<A>, refinement: Predicate.Refinement<A, B>): Effect.Effect<B>
function firstWhere<A>(stream: Stream.Stream<A>, predicate: Predicate.Predicate<A>): Effect.Effect<A>
function firstWhere<A>(stream: Stream.Stream<A>, predicate: Predicate.Predicate<A>) {
  return stream.pipe(
    Stream.filter(predicate),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.timeout("5 seconds"),
    Effect.orDie,
  )
}

const current = <A>(stream: Stream.Stream<A>) => firstWhere(stream, Function.constTrue)

const startListening = DevToolsClients.use((clients) =>
  clients.start(0).pipe(
    Effect.andThen(firstWhere(clients.status, Domain.ServerStatus.$is("Listening"))),
    Effect.map((listening) => listening.port),
  ),
)

const connectDemo = (port: number, name: string) =>
  demo.pipe(Effect.provide(DevTools.layer(`ws://localhost:${port}/?name=${name}`)), Effect.forkScoped)

const FirstOnly = [counter("first.only", 7)]

const SecondOnly = [counter("second.only", 7)]

const clientsWhere = (predicate: Predicate.Predicate<Domain.ClientsView>) =>
  DevToolsClients.use((clients) => firstWhere(clients.clients, predicate))

const polledWhere = (predicate: Predicate.Predicate<PolledMetrics>) =>
  Poller.MetricsPoller.use((poller) => firstWhere(poller.changes, predicate))

const viewsWhere = (predicate: Predicate.Predicate<ReadonlyArray<MetricView>>) =>
  polledWhere((polled) => predicate(Frame.frameViews(polled.frame))).pipe(
    Effect.map((polled) => Frame.frameViews(polled.frame)),
  )

const viewIds = (views: ReadonlyArray<MetricView>) => Array.map(views, (view) => view.id)

const demoViews = (views: ReadonlyArray<MetricView>) => Array.filter(views, (view) => view.id.startsWith("demo."))

const hasDemoMetrics = (views: ReadonlyArray<MetricView>) => demoViews(views).length === 3

const demoMetricsAppear = viewsWhere(hasDemoMetrics)

const metricAppears = (id: string) => viewsWhere((views) => Array.contains(viewIds(views), id))

const firstOnlyAppears = metricAppears("first.only")

const secondOnlyAppears = metricAppears("second.only")

const metricsCleared = viewsWhere(Array.isReadonlyArrayEmpty)

const currentStatus = Poller.MetricsPoller.use((poller) => Effect.map(poller.current, (polled) => polled.status))

const isStalled = (polled: PolledMetrics) => PollingStatus.guards.Stalled(polled.status)

const isObserved = (polled: PolledMetrics) => Frame.MetricsFrame.guards.Observed(polled.frame)

const describeView = (view: MetricView) => `${view.id} ${view.type} ${Option.getOrElse(view.unit, () => "no unit")}`

const requestsKey = seriesKey(counter("requests", 0))

const sampledSeries = (history: MetricHistory, key: string) =>
  Record.get(history, key).pipe(
    Option.filter(SeriesHistory.guards.Counter),
    Option.match({
      onNone: () => [],
      onSome: (series) => Array.map(series.samples, (sample) => sample.value),
    }),
  )

const requestValues = (frame: Frame.MetricsFrame) => sampledSeries(Frame.frameHistory(frame), requestsKey)

const observed = (frame: Frame.MetricsFrame) =>
  Frame.MetricsFrame.match(frame, {
    Empty: () => Option.none<readonly [Domain.ClientId, Domain.SampleId, Frame.SelectionGeneration]>(),
    Observed: (snapshot) => Option.some([snapshot.clientId, snapshot.sampleId, snapshot.selectionGeneration] as const),
  })

itWithClients.live("polls the active client and publishes its metrics as views", () =>
  Effect.gen(function* () {
    const poller = yield* Poller.MetricsPoller
    const port = yield* startListening

    yield* connectDemo(port, "demo-app")

    const views = yield* demoMetricsAppear.pipe(Effect.map(demoViews))
    const latest = yield* poller.latest.pipe(Effect.map(demoViews))
    const status = yield* currentStatus
    const [latency, queueDepth, requests] = views

    expect(status).toEqual(PollingStatus.cases.Polling.make({ clientId: Domain.ClientId.make(1) }))
    expect(Array.map(views, describeView)).toEqual([
      "demo.latency Histogram ms",
      "demo.queue_depth Gauge no unit",
      "demo.requests Counter req",
    ])
    expect(Array.map(latest, describeView)).toEqual(Array.map(views, describeView))
    expect(requests?.headline).toMatch(/^\d+ req$/)
    expect(queueDepth?.headline).toMatch(/^\d+$/)
    expect(latency?.headline).toMatch(/^[\d.]+ ms \(mean\)$/)
    expect(Array.map(latency?.details ?? [], (row) => row.label)).toEqual([
      "Count",
      "Sum",
      "Min",
      "Max",
      "≤ 25 ms",
      "(25, 50] ms",
      "(50, 75] ms",
      "(75, 100] ms",
      "(100, 125] ms",
      "(125, 150] ms",
      "> 150 ms",
    ])
  }),
)

itPollingOnce.live(
  "a poll that gives up and a refresh that waits share one MetricsRequest, and the refresh gets the frame of its reply",
  () =>
    Effect.gen(function* () {
      const clients = yield* DevToolsClients
      const poller = yield* Poller.MetricsPoller
      const port = yield* startListening
      const app = yield* connectMetricsApp(port, [counter("requests", 7)], { unanswered: [1] })

      yield* app.requested(1)
      yield* polledWhere(isStalled)

      const refreshing = yield* Effect.forkScoped(poller.refresh(Domain.ClientId.make(1)), { startImmediately: true })

      yield* app.report([counter("requests", 8)])
      yield* app.send

      const refreshed = yield* Fiber.join(refreshing)
      const read = yield* poller.current

      yield* app.report([counter("requests", 99)])

      const barrier = yield* clients.requestMetrics(Domain.ClientId.make(1))
      const requests = yield* app.requests

      expect(barrier.snapshot.metrics).toEqual([counter("requests", 99)])
      expect(requests).toBe(2)
      expect(read.status).toEqual(PollingStatus.cases.Polling.make({ clientId: Domain.ClientId.make(1) }))
      expect(observed(read.frame)).toEqual(
        Option.some([Domain.ClientId.make(1), Domain.SampleId.make(1), Frame.SelectionGeneration.make(1)] as const),
      )
      expect(requestValues(read.frame)).toEqual([8])
      expect(refreshed).toEqual(Poller.Refreshed.Recorded({ polled: read }))
    }),
)

itPollingOnce.live("a snapshot the client sends unasked while Stalled clears Stalled and becomes one frame", () =>
  Effect.gen(function* () {
    const poller = yield* Poller.MetricsPoller
    const port = yield* startListening
    const app = yield* connectMetricsApp(port, [counter("requests", 7)], { unanswered: [1] })

    yield* polledWhere(isStalled)

    const frames = yield* poller.changes.pipe(
      Stream.filter(isObserved),
      Stream.take(2),
      Stream.runCollect,
      Effect.forkScoped,
    )

    yield* app.send
    yield* polledWhere(isObserved)
    yield* app.report([counter("requests", 9)])
    yield* app.send

    const published = yield* Fiber.join(frames)
    const requests = yield* app.requests

    expect(Array.map(published, (polled) => polled.status)).toEqual([
      PollingStatus.cases.Polling.make({ clientId: Domain.ClientId.make(1) }),
      PollingStatus.cases.Polling.make({ clientId: Domain.ClientId.make(1) }),
    ])
    expect(Array.map(published, (polled) => requestValues(polled.frame))).toEqual([[7], [7, 9]])
    expect(Array.map(published, (polled) => observed(polled.frame))).toEqual([
      Option.some([Domain.ClientId.make(1), Domain.SampleId.make(1), Frame.SelectionGeneration.make(1)] as const),
      Option.some([Domain.ClientId.make(1), Domain.SampleId.make(2), Frame.SelectionGeneration.make(1)] as const),
    ])
    expect(requests).toBe(1)
  }),
)

itPollingOnce.live("a snapshot from the client that was active before never enters the new client's frame", () =>
  Effect.gen(function* () {
    const clients = yield* DevToolsClients
    const port = yield* startListening
    const first = yield* connectMetricsApp(port, [counter("requests", 100)], { name: "first", unanswered: [1] })

    yield* first.requested(1)

    const second = yield* connectMetricsApp(port, [counter("requests", 5)], { name: "second", unanswered: [1] })

    yield* clientsWhere((view) => view.clients.length === 2)
    yield* clients.select(Domain.ClientId.make(2))
    yield* second.requested(1)

    const late = yield* Effect.forkScoped(clients.requestMetrics(Domain.ClientId.make(1)), { startImmediately: true })

    yield* first.send
    yield* Fiber.join(late)
    yield* second.send

    const { frame } = yield* polledWhere(isObserved)

    expect(observed(frame)).toEqual(
      Option.some([Domain.ClientId.make(2), Domain.SampleId.make(1), Frame.SelectionGeneration.make(2)] as const),
    )
    expect(requestValues(frame)).toEqual([5])
  }),
)

itPollingOnce.live("reading the frame asks no client for metrics", () =>
  Effect.gen(function* () {
    const clients = yield* DevToolsClients
    const poller = yield* Poller.MetricsPoller
    const port = yield* startListening
    const app = yield* connectMetricsApp(port, SecondOnly)

    yield* polledWhere(isObserved)
    yield* Effect.replicateEffect(poller.current, 3, { discard: true })
    yield* poller.latest
    yield* clients.requestMetrics(Domain.ClientId.make(1))

    const requests = yield* app.requests

    expect(requests).toBe(2)
  }),
)

itWithRequestTimeout.live(
  "selecting another client stops polling the previous one and clears the views until the new client answers",
  () =>
    Effect.gen(function* () {
      const clients = yield* DevToolsClients
      const poller = yield* Poller.MetricsPoller
      const port = yield* startListening
      const first = yield* connectMetricsApp(port, FirstOnly)

      yield* poller.setPollInterval(Duration.millis(25))
      yield* firstOnlyAppears

      const second = yield* connectMetricsApp(port, SecondOnly, { unanswered: [1] })

      yield* clientsWhere((view) => view.clients.length === 2)
      yield* clients.select(Domain.ClientId.make(2))

      const cleared = yield* metricsCleared

      yield* clients.requestMetrics(Domain.ClientId.make(1))

      const firstRequestsAtSwitch = yield* first.requests

      yield* second.requested(1)
      yield* second.send

      const views = yield* secondOnlyAppears
      const status = yield* currentStatus

      yield* second.requested(10)

      const firstRequestsLater = yield* first.requests

      expect(cleared).toEqual([])
      expect(Array.map(views, (view) => `${view.id} ${view.headline}`)).toEqual(["second.only 7"])
      expect(status).toEqual(PollingStatus.cases.Polling.make({ clientId: Domain.ClientId.make(2) }))
      expect(firstRequestsLater - firstRequestsAtSwitch).toBe(0)
    }),
)

itWithClients.live("selecting another client while paused polls it without resume", () =>
  Effect.gen(function* () {
    const clients = yield* DevToolsClients
    const poller = yield* Poller.MetricsPoller
    const port = yield* startListening

    yield* connectMetricsApp(port, FirstOnly)
    yield* poller.setPollInterval(Duration.millis(25))
    yield* firstOnlyAppears
    yield* poller.reset

    const paused = yield* currentStatus

    yield* connectMetricsApp(port, SecondOnly)
    yield* clientsWhere((view) => view.clients.length === 2)
    yield* clients.requestMetrics(Domain.ClientId.make(1))

    const pausedAfterConnect = yield* currentStatus
    const viewsAfterConnect = yield* poller.latest

    yield* clients.select(Domain.ClientId.make(2))

    const views = yield* secondOnlyAppears
    const status = yield* currentStatus

    expect(paused).toEqual(PollingStatus.cases.Paused.make({ clientId: Domain.ClientId.make(1) }))
    expect(pausedAfterConnect).toEqual(PollingStatus.cases.Paused.make({ clientId: Domain.ClientId.make(1) }))
    expect(viewsAfterConnect).toEqual([])
    expect(viewIds(views)).toEqual(["second.only"])
    expect(status).toEqual(PollingStatus.cases.Polling.make({ clientId: Domain.ClientId.make(2) }))
  }),
)

itWithClients.live("a new poll interval takes effect immediately", () =>
  Effect.gen(function* () {
    const poller = yield* Poller.MetricsPoller
    const port = yield* startListening
    const client = yield* connectMetricsApp(port, SecondOnly)

    yield* secondOnlyAppears
    yield* poller.setPollInterval(Duration.seconds(30))
    yield* poller.setPollInterval(Duration.millis(25))
    yield* client.requested(12).pipe(Effect.timeout("2 seconds"))

    const interval = yield* current(poller.pollInterval)

    expect(Duration.toMillis(interval)).toBe(25)
  }),
)

itWithRequestTimeout.effect(
  "a request left unanswered makes polling Stalled, later polls wait for it, and the next snapshot ends the stall",
  () =>
    Effect.gen(function* () {
      const poller = yield* Poller.MetricsPoller
      const port = yield* startListening
      const app = yield* connectMetricsApp(port, SecondOnly, { unanswered: [1] })

      yield* poller.setPollInterval(Duration.millis(25))
      yield* app.requested(1)
      yield* TestClock.adjust("200 millis")

      const stalled = yield* TestClock.withLive(polledWhere(isStalled))

      yield* TestClock.adjust("5 seconds")
      yield* app.send

      const answered = yield* TestClock.withLive(polledWhere(isObserved))
      const requestsUntilAnswered = yield* app.requests

      yield* TestClock.adjust("25 millis").pipe(Effect.forever, Effect.raceFirst(app.requested(2)))

      expect(stalled.status).toEqual(PollingStatus.cases.Stalled.make({ clientId: Domain.ClientId.make(1) }))
      expect(requestsUntilAnswered).toBe(1)
      expect(answered.status).toEqual(PollingStatus.cases.Polling.make({ clientId: Domain.ClientId.make(1) }))
      expect(viewIds(Frame.frameViews(answered.frame))).toEqual(["second.only"])
    }),
)

itWithClients.effect("setPollInterval rejects intervals that are not positive and finite", () =>
  Effect.gen(function* () {
    const poller = yield* Poller.MetricsPoller
    const zero = yield* Effect.flip(poller.setPollInterval(Duration.zero))
    const infinite = yield* Effect.flip(poller.setPollInterval(Duration.infinity))
    const interval = yield* current(poller.pollInterval)

    expect(zero).toBeInstanceOf(InvalidPollInterval)

    if (isInvalidPollInterval(zero)) {
      expect(Duration.toMillis(zero.interval)).toBe(0)
    }

    expect(infinite).toBeInstanceOf(InvalidPollInterval)

    if (isInvalidPollInterval(infinite)) {
      expect(Duration.toMillis(infinite.interval)).toBe(Infinity)
    }

    expect(Duration.toMillis(interval)).toBe(500)
  }),
)

itWithClients.live("disconnecting the active client clears the metrics, and polling goes idle", () =>
  Effect.gen(function* () {
    const poller = yield* Poller.MetricsPoller
    const port = yield* startListening
    const app = yield* connectDemo(port, "demo-app")

    yield* poller.setPollInterval(Duration.millis(25))
    yield* demoMetricsAppear
    yield* Fiber.interrupt(app)

    const cleared = yield* metricsCleared
    const status = yield* currentStatus

    expect(cleared).toEqual([])
    expect(status).toEqual(PollingStatus.cases.Idle.make({}))
  }),
)

itWithClients.live("reset clears the metrics and pauses polling until resume restarts it for the active client", () =>
  Effect.gen(function* () {
    const clients = yield* DevToolsClients
    const poller = yield* Poller.MetricsPoller
    const port = yield* startListening

    yield* connectMetricsApp(port, SecondOnly)
    yield* poller.setPollInterval(Duration.millis(25))
    yield* secondOnlyAppears
    yield* poller.reset

    const afterReset = yield* poller.latest
    const paused = yield* currentStatus

    yield* clients.requestMetrics(Domain.ClientId.make(1))

    const afterPause = yield* poller.latest

    yield* poller.resume

    const resumed = yield* secondOnlyAppears
    const status = yield* currentStatus

    expect(afterReset).toEqual([])
    expect(paused).toEqual(PollingStatus.cases.Paused.make({ clientId: Domain.ClientId.make(1) }))
    expect(afterPause).toEqual([])
    expect(viewIds(resumed)).toEqual(["second.only"])
    expect(status).toEqual(PollingStatus.cases.Polling.make({ clientId: Domain.ClientId.make(1) }))
  }),
)

itWithClients.live("a second reset publishes nothing", () =>
  Effect.gen(function* () {
    const poller = yield* Poller.MetricsPoller
    const port = yield* startListening

    yield* connectMetricsApp(port, SecondOnly)
    yield* secondOnlyAppears
    yield* poller.reset

    const listening = yield* Deferred.make<void>()

    const collecting = yield* poller.changes.pipe(
      Stream.tap(() => Deferred.succeed(listening, undefined)),
      Stream.takeUntil((polled) => PollingStatus.guards.Polling(polled.status)),
      Stream.runCollect,
      Effect.forkScoped,
    )

    yield* Deferred.await(listening)
    yield* poller.reset
    yield* poller.resume

    const published = yield* Fiber.join(collecting)

    expect(Array.map(published, (polled) => polled.status)).toEqual([
      PollingStatus.cases.Paused.make({ clientId: Domain.ClientId.make(1) }),
      PollingStatus.cases.Polling.make({ clientId: Domain.ClientId.make(1) }),
    ])
  }),
)

type FakeApps = {
  readonly send: (id: number, metrics: ReadonlyArray<DevToolsSchema.Metric>) => Effect.Effect<void>
  readonly activate: (id: number) => Effect.Effect<void>
  readonly disconnect: Effect.Effect<void>
  readonly asked: Effect.Effect<Domain.ClientId>
  /** The clients asked since `asked` or `askedSince` last ran. */
  readonly askedSince: Effect.Effect<ReadonlyArray<Domain.ClientId>>
}

const withFakeApps = Effect.fnUntraced(function* <A, E>(
  body: (apps: FakeApps) => Effect.Effect<A, E, Poller.MetricsPoller | Scope.Scope>,
) {
  const active = yield* SubscriptionRef.make<Domain.ClientsView>({ clients: [], active: Option.none() })
  const snapshots = yield* PubSub.unbounded<Domain.ObservedSnapshot>()
  const asks = yield* Queue.unbounded<Domain.ClientId>()
  const sent = yield* Ref.make(0)

  const clients = Layer.mock(DevToolsClients, {
    observations: { status: Stream.never, clients: Stream.never },
    clients: SubscriptionRef.changes(active),
    observeMetrics: (id) =>
      PubSub.subscribe(snapshots).pipe(
        Effect.map((subscription) =>
          Stream.fromSubscription(subscription).pipe(Stream.filter((snapshot) => snapshot.clientId === id)),
        ),
      ),
    requestMetrics: (id) => Queue.offer(asks, id).pipe(Effect.andThen(Effect.never)),
  })

  const apps: FakeApps = {
    send: Effect.fnUntraced(function* (id, metrics) {
      const sampleId = yield* Ref.updateAndGet(sent, (count) => count + 1).pipe(
        Effect.map((count) => Domain.SampleId.make(count)),
      )

      const polledAt = yield* DateTime.now
      const snapshot = DevToolsSchema.MetricsSnapshot.make({ metrics })

      yield* PubSub.publish(snapshots, { clientId: Domain.ClientId.make(id), sampleId, polledAt, snapshot })
    }),
    activate: (id) => SubscriptionRef.set(active, { clients: [], active: Option.some(Domain.ClientId.make(id)) }),
    disconnect: SubscriptionRef.set(active, { clients: [], active: Option.none() }),
    asked: Queue.take(asks),
    askedSince: Queue.clear(asks),
  }

  return yield* body(apps).pipe(Effect.provide(Poller.metricsPollerLayer.pipe(Layer.provide(clients))))
})

const currentHistory = Poller.MetricsPoller.use((poller) =>
  Effect.map(poller.current, (polled) => Frame.frameHistory(polled.frame)),
)

const requestSamples = (history: MetricHistory) =>
  Record.get(history, requestsKey).pipe(
    Option.filter(SeriesHistory.guards.Counter),
    Option.match({
      onNone: () => [],
      onSome: (series) => Array.map(series.samples, (sample) => [DateTime.toEpochMillis(sample.at), sample.value]),
    }),
  )

const answered = (expected: { readonly millis: number; readonly requests: number }) =>
  Poller.MetricsPoller.use((poller) =>
    TestClock.withLive(
      firstWhere(poller.changes, (polled) =>
        Function.pipe(
          requestSamples(Frame.frameHistory(polled.frame)),
          Array.last,
          Option.exists((sample) => Equal.equals(sample, [expected.millis, expected.requests])),
        ),
      ),
    ).pipe(Effect.map((polled) => Frame.frameHistory(polled.frame))),
  )

describe("MetricsPoller cadence", () => {
  const firstAskTimesOut = TestClock.adjust("2 seconds")

  it.effect("a new poll interval asks the client at once, then waits the new interval between requests", () =>
    withFakeApps((apps) =>
      Effect.gen(function* () {
        const poller = yield* Poller.MetricsPoller

        const askedAfter = Effect.fnUntraced(function* (asked: {
          readonly interval: Duration.Input
          readonly wait: Duration.Input
        }) {
          yield* poller.setPollInterval(Duration.fromInputUnsafe(asked.interval))
          yield* apps.asked
          yield* firstAskTimesOut
          yield* apps.askedSince
          yield* TestClock.adjust(asked.wait)

          return yield* apps.askedSince
        })

        yield* apps.activate(1)
        yield* apps.asked
        yield* firstAskTimesOut

        const slow = yield* askedAfter({ interval: "30 seconds", wait: "29 seconds" })
        const fast = yield* askedAfter({ interval: "25 millis", wait: "10 seconds" })

        expect([slow.length, fast.length]).toEqual([0, 5])
      }),
    ),
  )

  for (const { change, stop } of [
    { change: "disconnected", stop: (apps: FakeApps) => apps.disconnect },
    { change: "reset", stop: () => Poller.MetricsPoller.use((poller) => Effect.orDie(poller.reset)) },
    { change: "paused", stop: () => Poller.MetricsPoller.use((poller) => Effect.orDie(poller.pause)) },
  ]) {
    it.effect(`a client that is ${change} is not asked again`, () =>
      withFakeApps((apps) =>
        Effect.gen(function* () {
          yield* apps.activate(1)
          yield* apps.asked
          yield* TestClock.adjust("10 seconds")

          const before = yield* apps.askedSince

          yield* stop(apps)
          yield* TestClock.adjust("10 seconds")

          const after = yield* apps.askedSince

          expect({ before: before.length, after }).toEqual({ before: 4, after: [] })
        }),
      ),
    )
  }

  it.effect("once another client is active only that client is asked", () =>
    withFakeApps((apps) =>
      Effect.gen(function* () {
        yield* apps.activate(1)
        yield* apps.asked
        yield* apps.activate(2)
        yield* apps.asked
        yield* TestClock.adjust("10 seconds")

        const asked = yield* apps.askedSince

        expect(asked).toEqual(Array.replicate(Domain.ClientId.make(2), 4))
      }),
    ),
  )
})

describe("MetricsPoller history", () => {
  it.effect(
    "every snapshot adds a sample stamped with when it was observed, even when the metrics did not change",
    () =>
      withFakeApps((apps) =>
        Effect.gen(function* () {
          yield* apps.activate(1)
          yield* apps.asked
          yield* apps.send(1, [counter("requests", 1)])
          yield* answered({ millis: 0, requests: 1 })
          yield* TestClock.adjust("500 millis")
          yield* apps.send(1, [counter("requests", 4)])
          yield* answered({ millis: 500, requests: 4 })
          yield* TestClock.adjust("500 millis")
          yield* apps.send(1, [counter("requests", 4)])
          yield* answered({ millis: 1000, requests: 4 })
          yield* TestClock.adjust("500 millis")
          yield* apps.send(1, [counter("requests", 9)])

          const samples = yield* answered({ millis: 1500, requests: 9 }).pipe(Effect.map(requestSamples))

          expect(samples).toEqual([
            [0, 1],
            [500, 4],
            [1000, 4],
            [1500, 9],
          ])
        }),
      ),
  )

  it.effect("reset clears the history, a snapshot sent while paused is not recorded, and resume records again", () =>
    withFakeApps((apps) =>
      Effect.gen(function* () {
        const poller = yield* Poller.MetricsPoller

        yield* apps.activate(1)
        yield* apps.asked
        yield* TestClock.adjust("500 millis")
        yield* apps.send(1, [counter("requests", 1)])
        yield* answered({ millis: 500, requests: 1 })
        yield* poller.reset

        const cleared = yield* currentHistory

        yield* TestClock.adjust("1 second")
        yield* apps.send(1, [counter("requests", 2)])

        const whilePaused = yield* currentHistory

        yield* poller.resume
        yield* apps.asked
        yield* apps.send(1, [counter("requests", 3)])

        const resumed = yield* answered({ millis: 1500, requests: 3 }).pipe(Effect.map(requestSamples))

        expect({ cleared, whilePaused, resumed }).toEqual({ cleared: {}, whilePaused: {}, resumed: [[1500, 3]] })
      }),
    ),
  )

  it.effect("another active client starts with an empty history", () =>
    withFakeApps((apps) =>
      Effect.gen(function* () {
        yield* apps.activate(1)
        yield* apps.asked
        yield* apps.send(1, [counter("requests", 1)])
        yield* answered({ millis: 0, requests: 1 })
        yield* TestClock.adjust("500 millis")
        yield* apps.send(1, [counter("requests", 1)])

        const first = yield* answered({ millis: 500, requests: 1 }).pipe(Effect.map(requestSamples))

        yield* apps.activate(2)
        yield* apps.asked
        yield* apps.send(2, [counter("requests", 50)])

        const second = yield* answered({ millis: 500, requests: 50 }).pipe(Effect.map(requestSamples))

        expect({ first, second }).toEqual({
          first: [
            [0, 1],
            [500, 1],
          ],
          second: [[500, 50]],
        })
      }),
    ),
  )

  it.effect("the last poll is when the latest snapshot arrived, and a reset or a new client forgets it", () =>
    withFakeApps((apps) =>
      Effect.gen(function* () {
        const poller = yield* Poller.MetricsPoller

        const lastPollMillis = poller.current.pipe(
          Effect.map((polled) => Option.map(Frame.framePolledAt(polled.frame), DateTime.toEpochMillis)),
        )

        yield* apps.activate(1)
        yield* apps.asked
        yield* apps.send(1, [counter("requests", 1)])
        yield* answered({ millis: 0, requests: 1 })
        yield* TestClock.adjust("500 millis")
        yield* apps.send(1, [counter("requests", 1)])
        yield* answered({ millis: 500, requests: 1 })

        const maybeAfterTwoPolls = yield* lastPollMillis

        yield* poller.reset

        const maybeAfterReset = yield* lastPollMillis

        yield* poller.resume
        yield* apps.asked
        yield* apps.send(1, [counter("requests", 1)])
        yield* answered({ millis: 500, requests: 1 })
        yield* apps.activate(2)
        yield* apps.asked

        const maybeAfterSelecting = yield* lastPollMillis

        yield* apps.send(2, [counter("requests", 50)])
        yield* answered({ millis: 500, requests: 50 })

        const maybeAfterAnotherClient = yield* lastPollMillis

        expect([maybeAfterTwoPolls, maybeAfterReset, maybeAfterSelecting, maybeAfterAnotherClient]).toEqual([
          Option.some(500),
          Option.none(),
          Option.none(),
          Option.some(500),
        ])
      }),
    ),
  )

  it.effect("a snapshot that arrives just before a request times out leaves polling Polling", () =>
    withFakeApps((apps) =>
      Effect.gen(function* () {
        const poller = yield* Poller.MetricsPoller

        yield* apps.activate(1)
        yield* apps.asked
        yield* TestClock.adjust("1999 millis")
        yield* apps.send(1, [counter("requests", 1)])
        yield* answered({ millis: 1999, requests: 1 })
        yield* TestClock.adjust("1 millis")
        yield* TestClock.adjust("500 millis")
        yield* apps.asked

        const { status } = yield* poller.current

        expect(status).toEqual(PollingStatus.cases.Polling.make({ clientId: Domain.ClientId.make(1) }))
      }),
    ),
  )
})
