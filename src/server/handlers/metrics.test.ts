import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Stream from "effect/Stream"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import { DevToolsClients, devToolsClientsLayer } from "@efftui/devtools/clients.ts"
import * as DevToolsDomain from "@efftui/devtools/domain.ts"
import * as MetricsFrame from "@efftui/metrics/frame.ts"
import { SeriesHistory } from "@efftui/metrics/history.ts"
import * as MetricsPoller from "@efftui/metrics/poller.ts"
import { PollingStatus } from "@efftui/metrics/polling.ts"
import type { PolledMetrics } from "@efftui/metrics/polling.ts"
import * as Api from "@efftui/server/Api.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import * as MetricsApp from "@efftui/testing/metrics-app.ts"
import * as SessionApi from "@efftui/testing/session-api.ts"
import { spanStoreLayer } from "@efftui/tracer/SpanStore.ts"

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer))

const pollingOnce = Layer.mergeAll(
  spanStoreLayer,
  MetricsPoller.metricsPollerLayer.pipe(
    Layer.provide(Layer.succeed(MetricsPoller.MetricsRequestTimeout, Duration.millis(100))),
    Layer.provide(Layer.succeed(MetricsPoller.InitialPollInterval, Duration.hours(1))),
  ),
).pipe(Layer.provideMerge(devToolsClientsLayer))

const polledTwice = Layer.mergeAll(
  spanStoreLayer,
  devToolsClientsLayer,
  MetricsApp.polledMetrics(
    [
      [MetricsApp.counter("requests", 1), MetricsApp.gauge("queue", 4), MetricsApp.counter("errors", 0)],
      [MetricsApp.counter("requests", 3), MetricsApp.gauge("queue", 2), MetricsApp.counter("errors", 1)],
    ],
    { client: DevToolsDomain.ClientId.make(1), every: Duration.millis(500) },
  ),
)

const polledNonFinite = Layer.mergeAll(
  spanStoreLayer,
  devToolsClientsLayer,
  MetricsApp.polledMetrics(
    [
      [
        MetricsApp.observedHistogram("latency", [[10, 2]], {
          count: 2,
          sum: Infinity,
          min: -Infinity,
          max: Number.NaN,
        }),
      ],
    ],
    {
      client: DevToolsDomain.ClientId.make(1),
      every: Duration.millis(500),
    },
  ),
)

const requestsKey = '["Counter","requests",null,[]]'

const errorsKey = '["Counter","errors",null,[]]'

const counterValues = (frame: MetricsFrame.MetricsFrame, key: string) =>
  Record.get(MetricsFrame.frameHistory(frame), key).pipe(
    Option.filter(SeriesHistory.guards.Counter),
    Option.match({ onNone: () => [], onSome: (history) => Array.map(history.samples, (sample) => sample.value) }),
  )

const startListening = DevToolsClients.use((clients) =>
  clients.start(0).pipe(
    Effect.andThen(
      clients.status.pipe(
        Stream.filter(DevToolsDomain.ServerStatus.$is("Listening")),
        Stream.runHead,
        Effect.flatMap(Effect.fromOption),
      ),
    ),
    Effect.map((listening) => listening.port),
  ),
)

const polledWhere = (predicate: (polled: PolledMetrics) => boolean) =>
  MetricsPoller.MetricsPoller.use((poller) => poller.changes.pipe(Stream.filter(predicate), Stream.runHead))

describe("GET /api/metrics", () => {
  it.live(
    "after a poll that gives up and a refresh that waits share one MetricsRequest, it serves that frame without asking",
    () =>
      SessionApi.inSession(
        Effect.gen(function* () {
          const clients = yield* DevToolsClients
          const poller = yield* MetricsPoller.MetricsPoller
          const client = yield* SessionApi.apiClient
          const port = yield* startListening

          const app = yield* MetricsApp.connectMetricsApp(port, [MetricsApp.counter("requests", 7)], {
            unanswered: [1],
          })

          yield* app.requested(1)
          yield* polledWhere((polled) => PollingStatus.guards.Stalled(polled.status))

          const refreshing = yield* Effect.forkScoped(poller.refresh(DevToolsDomain.ClientId.make(1)), {
            startImmediately: true,
          })

          yield* app.report([MetricsApp.counter("requests", 8)])
          yield* app.send

          const refreshed = yield* Fiber.join(refreshing)
          const served = yield* client.metrics.current({ query: {} })

          yield* app.report([MetricsApp.counter("requests", 99)])

          const barrier = yield* clients.requestMetrics(DevToolsDomain.ClientId.make(1))
          const requests = yield* app.requests

          expect(barrier.snapshot.metrics).toEqual([MetricsApp.counter("requests", 99)])
          expect(requests).toBe(2)
          expect(served.status).toEqual(PollingStatus.cases.Polling.make({ clientId: DevToolsDomain.ClientId.make(1) }))
          expect(refreshed).toEqual(
            MetricsPoller.Refreshed.Recorded({ polled: { status: served.status, frame: served.frame } }),
          )
          expect(counterValues(served.frame, requestsKey)).toEqual([8])
          expect(served.meta).toEqual({
            limit: 100,
            total: 1,
            returned: 1,
            truncated: false,
            byteBudgetReached: false,
            clippedValues: 0,
          })
        }),
        { services: pollingOnce },
      ),
    10_000,
  )

  it.live("with no active client it answers 200 with an empty frame and status Idle", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient
        const served = yield* client.metrics.current({ query: {} })

        expect(served.status).toEqual(PollingStatus.cases.Idle.make({}))
        expect(served.frame).toEqual(
          MetricsFrame.MetricsFrame.cases.Empty.make({
            clientId: Option.none(),
            selectionGeneration: MetricsFrame.SelectionGeneration.make(0),
          }),
        )
        expect(served.meta).toMatchObject({ total: 0, returned: 0, truncated: false })
      }),
    ),
  )

  it.live("seriesLimit keeps the first series and only their history, and says the frame was cut", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient
        const served = yield* client.metrics.current({ query: { seriesLimit: 2 } })

        expect(Array.map(MetricsFrame.frameViews(served.frame), (view) => view.id)).toEqual(["errors", "queue"])
        expect(Record.keys(MetricsFrame.frameHistory(served.frame)).length).toBe(2)
        expect(counterValues(served.frame, errorsKey)).toEqual([0, 1])
        expect(counterValues(served.frame, requestsKey)).toEqual([])
        expect(served.meta).toEqual({
          limit: 2,
          total: 3,
          returned: 2,
          truncated: true,
          byteBudgetReached: false,
          clippedValues: 0,
        })
      }),
      { services: polledTwice },
    ),
  )

  it.live("a histogram's non-finite sum, min and max reach the client unchanged, sent as strings", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient
        const credentials = yield* SessionApi.sessionCredentials
        const served = yield* client.metrics.current({ query: {} })
        const raw = yield* SessionApi.request("GET", "/api/metrics", credentials)

        expect(Array.map(MetricsFrame.frameViews(served.frame), (view) => view.observations)).toEqual([
          Option.some({ count: 2, sum: Infinity, min: -Infinity, max: Number.NaN }),
        ])
        expect(raw.body).toContain('"observations":{"count":2,"sum":"Infinity","min":"-Infinity","max":"NaN"}')
      }),
      { services: polledNonFinite },
    ),
  )
})

describe("GET /api/metrics/history", () => {
  it.live("returns one series of the active client's frame, and UnknownSeries for a key it lacks", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient
        const view = yield* client.metrics.history({ query: { key: requestsKey } })
        const error = yield* client.metrics.history({ query: { key: "missing" } }).pipe(Effect.flip)

        expect([view.clientId, view.selectionGeneration, view.key]).toEqual([
          DevToolsDomain.ClientId.make(1),
          MetricsFrame.SelectionGeneration.make(1),
          requestsKey,
        ])
        expect(
          SeriesHistory.guards.Counter(view.series) ? Array.map(view.series.samples, (sample) => sample.value) : [],
        ).toEqual([1, 3])
        expect(error).toEqual(Api.UnknownSeries.make({ key: "missing" }))
      }),
      { services: polledTwice },
    ),
  )
})

const isObserved = (polled: PolledMetrics) => MetricsFrame.MetricsFrame.guards.Observed(polled.frame)

const clientsWhere = (count: number) =>
  DevToolsClients.use((clients) =>
    clients.clients.pipe(
      Stream.filter((view) => view.clients.length === count),
      Stream.runHead,
    ),
  )

const unrecorded = (refreshed: Api.RefreshedMetrics | Api.RefreshStalled) =>
  Api.RefreshedMetrics.guards.Unrecorded(refreshed)
    ? Option.some({
        clientId: refreshed.clientId,
        sampleId: refreshed.sampleId,
        series: Array.map(refreshed.views, (view) => view.id),
      })
    : Option.none()

const answeredOnce = Effect.fnUntraced(function* (app: MetricsApp.MetricsApp, id: DevToolsDomain.ClientId) {
  const clients = yield* DevToolsClients

  yield* app.report([MetricsApp.counter("requests", 99)])

  const barrier = yield* clients.requestMetrics(id)
  const requests = yield* app.requests

  return { barrier: barrier.snapshot.metrics, requestsBefore: requests - 1 }
})

const shortRequestTimeout = Effect.provideService(MetricsPoller.MetricsRequestTimeout, Duration.millis(300))

describe("POST /api/metrics/refresh", () => {
  it.live(
    "refreshing a client that is not active answers its snapshot and leaves the active client's frame, history and generation alone",
    () =>
      SessionApi.inSession(
        Effect.gen(function* () {
          const client = yield* SessionApi.apiClient
          const port = yield* startListening

          const first = yield* MetricsApp.connectMetricsApp(port, [MetricsApp.counter("requests", 7)], {
            name: "first",
          })

          const maybeBefore = yield* polledWhere(isObserved)
          const second = yield* MetricsApp.connectMetricsApp(port, [MetricsApp.counter("queue", 5)], { name: "second" })

          yield* clientsWhere(2)

          const refreshed = yield* client.metrics.refresh({
            query: {},
            payload: { clientId: DevToolsDomain.ClientId.make(2) },
          })

          const after = yield* client.metrics.current({ query: {} })
          const clients = yield* client.session.clients()
          const secondRequests = yield* second.requests
          const firstAsked = yield* answeredOnce(first, DevToolsDomain.ClientId.make(1))

          expect(unrecorded(refreshed)).toEqual(
            Option.some({
              clientId: DevToolsDomain.ClientId.make(2),
              sampleId: DevToolsDomain.SampleId.make(1),
              series: ["queue"],
            }),
          )
          expect(Option.map(maybeBefore, (polled) => polled.frame)).toEqual(Option.some(after.frame))
          expect([after.frame.selectionGeneration, counterValues(after.frame, requestsKey)]).toEqual([
            MetricsFrame.SelectionGeneration.make(1),
            [7],
          ])
          expect([clients.active, secondRequests, firstAsked]).toEqual([
            Option.some(DevToolsDomain.ClientId.make(1)),
            1,
            { barrier: [MetricsApp.counter("requests", 99)], requestsBefore: 1 },
          ])
        }),
        { services: pollingOnce },
      ),
    10_000,
  )

  it.live("refreshing the active client answers the frame its new snapshot was recorded in", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient
        const port = yield* startListening
        const app = yield* MetricsApp.connectMetricsApp(port, [MetricsApp.counter("requests", 7)])

        yield* polledWhere(isObserved)
        yield* app.report([MetricsApp.counter("requests", 8)])

        const refreshed = yield* client.metrics.refresh({ query: {}, payload: {} })
        const served = yield* client.metrics.current({ query: {} })

        expect(refreshed).toEqual(Api.RefreshedMetrics.cases.Recorded.make(served))
        expect([served.frame.selectionGeneration, counterValues(served.frame, requestsKey)]).toEqual([
          MetricsFrame.SelectionGeneration.make(1),
          [7, 8],
        ])
      }),
      { services: pollingOnce },
    ),
  )

  it.live(
    "joins the request already outstanding and answers 202 Stalled past the request timeout, leaving the request outstanding",
    () =>
      SessionApi.inSession(
        Effect.gen(function* () {
          const client = yield* SessionApi.apiClient
          const port = yield* startListening

          const app = yield* MetricsApp.connectMetricsApp(port, [MetricsApp.counter("requests", 7)], {
            unanswered: [1],
          })

          yield* app.requested(1)
          yield* polledWhere((polled) => PollingStatus.guards.Stalled(polled.status))

          const refreshed = yield* client.metrics.refresh({ query: {}, payload: {} })
          const requests = yield* app.requests

          yield* app.send

          const maybeRecorded = yield* polledWhere(isObserved)
          const asked = yield* answeredOnce(app, DevToolsDomain.ClientId.make(1))

          expect([refreshed, requests]).toEqual([
            Api.RefreshStalled.make({ clientId: DevToolsDomain.ClientId.make(1) }),
            1,
          ])
          expect(Option.map(maybeRecorded, (polled) => counterValues(polled.frame, requestsKey))).toEqual(
            Option.some([7]),
          )
          expect(asked).toEqual({ barrier: [MetricsApp.counter("requests", 99)], requestsBefore: 1 })
        }),
        { services: pollingOnce },
      ).pipe(shortRequestTimeout),
    10_000,
  )

  it.live(
    "a refresh of a client that hangs is bounded by the timeout even when the active client changes meanwhile",
    () =>
      SessionApi.inSession(
        Effect.gen(function* () {
          const client = yield* SessionApi.apiClient
          const port = yield* startListening

          const first = yield* MetricsApp.connectMetricsApp(port, [MetricsApp.counter("requests", 7)], {
            name: "first",
            unanswered: [1],
          })

          yield* first.requested(1)
          yield* MetricsApp.connectMetricsApp(port, [MetricsApp.counter("queue", 5)], { name: "second" })
          yield* clientsWhere(2)

          const refreshing = yield* Effect.forkScoped(
            client.metrics.refresh({ query: {}, payload: { clientId: DevToolsDomain.ClientId.make(1) } }),
          )

          const selected = yield* client.writes.selectClient({
            headers: {},
            payload: { clientId: DevToolsDomain.ClientId.make(2) },
          })

          const refreshed = yield* Fiber.join(refreshing)

          expect([selected.active, refreshed]).toEqual([
            DevToolsDomain.ClientId.make(2),
            Api.RefreshStalled.make({ clientId: DevToolsDomain.ClientId.make(1) }),
          ])
        }),
        { services: pollingOnce },
      ).pipe(shortRequestTimeout),
  )

  it.live("with no active client it answers the empty Idle frame", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient
        const refreshed = yield* client.metrics.refresh({ query: {}, payload: {} })

        expect(refreshed).toEqual(
          Api.RefreshedMetrics.cases.Recorded.make({
            status: PollingStatus.cases.Idle.make({}),
            frame: MetricsFrame.MetricsFrame.cases.Empty.make({
              clientId: Option.none(),
              selectionGeneration: MetricsFrame.SelectionGeneration.make(0),
            }),
            meta: { limit: 100, total: 0, returned: 0, truncated: false, byteBudgetReached: false, clippedValues: 0 },
          }),
        )
      }),
    ),
  )

  it.live("while polling is paused it answers the active client's snapshot and records nothing", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient
        const port = yield* startListening
        const app = yield* MetricsApp.connectMetricsApp(port, [MetricsApp.counter("requests", 7)])

        yield* polledWhere(isObserved)
        yield* client.writes.resetMetrics({ headers: {} })
        yield* app.report([MetricsApp.counter("requests", 9)])

        const refreshed = yield* client.metrics.refresh({ query: {}, payload: {} })
        const served = yield* client.metrics.current({ query: {} })

        expect(unrecorded(refreshed)).toEqual(
          Option.some({
            clientId: DevToolsDomain.ClientId.make(1),
            sampleId: DevToolsDomain.SampleId.make(2),
            series: ["requests"],
          }),
        )
        expect([served.status, served.frame]).toEqual([
          PollingStatus.cases.Paused.make({ clientId: DevToolsDomain.ClientId.make(1) }),
          MetricsFrame.MetricsFrame.cases.Empty.make({
            clientId: Option.some(DevToolsDomain.ClientId.make(1)),
            selectionGeneration: MetricsFrame.SelectionGeneration.make(1),
          }),
        ])
      }),
      { services: pollingOnce },
    ),
  )

  it.live("a client that is not connected is 404 ClientNotConnected", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient
        const credentials = yield* SessionApi.sessionCredentials

        const error = yield* client.metrics
          .refresh({ query: {}, payload: { clientId: DevToolsDomain.ClientId.make(9) } })
          .pipe(Effect.flip)

        const raw = yield* SessionApi.request("POST", "/api/metrics/refresh", credentials, `{"clientId":9}`)

        expect(error).toEqual(Api.ClientNotConnected.make({ clientId: DevToolsDomain.ClientId.make(9) }))
        expect([raw.status, raw.body]).toEqual([404, '{"_tag":"ClientNotConnected","clientId":9}'])
      }),
    ),
  )
})
