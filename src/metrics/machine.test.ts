import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Stream from "effect/Stream"
import * as DevTools from "effect/devtools/DevTools"

import { CommandRequest, CommandRequests } from "@efftui/commands/CommandRequests.ts"
import { demo } from "@efftui/demo/program.ts"
import { ClientId } from "@efftui/devtools/domain.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { counter, frequency, gauge, histogram, observedHistogram, summary } from "@efftui/testing/metrics-app.ts"
import {
  chartsAfter,
  listOf,
  reach,
  sendAll,
  startListening,
  startMetricsApp,
  startMetricsSection,
  treeAfter,
} from "@efftui/testing/metrics-section.ts"
import type { MetricsSection } from "@efftui/testing/metrics-section.ts"
import { appLayers } from "@efftui/testing/remote-session.ts"
import { createEffectActor, send, waitFor } from "@xstate/effect"
import type { EffectActor } from "@xstate/effect"

import { metricsMachine } from "./machine.ts"
import type { MetricsEvent } from "./machine.ts"
import { MetricsPoller } from "./poller.ts"
import { PollingStatus } from "./polling.ts"
import { TreeRow } from "./tree.ts"
import type { MetricsTreePane } from "./views/tree/pane.ts"

type SectionActor = EffectActor<typeof metricsMachine>

type SectionSnapshot = ReturnType<SectionActor["getSnapshot"]>

const times = (count: number, event: MetricsEvent) => Array.replicate(event, count)

const transitioned = Effect.fnUntraced(function* (actor: SectionActor, event: MetricsEvent) {
  const handled = yield* Deferred.make<unknown>()
  const sent = { ...event }

  yield* Effect.acquireRelease(
    Effect.sync(() =>
      actor.inspect((inspection) => {
        if (inspection.type === "@xstate.transition" && inspection.event === sent) {
          Deferred.doneUnsafe(handled, Effect.succeed(inspection.snapshot))
        }
      }),
    ),
    (subscription) => Effect.sync(() => subscription.unsubscribe()),
  )
  yield* send(actor, sent)

  const settled = yield* Deferred.await(handled).pipe(Effect.timeout("2 seconds"), Effect.orDie)

  return yield* waitFor(actor, (snapshot) => snapshot === settled, { timeout: "5 seconds" })
})

const connectDemo = (port: number) =>
  demo.pipe(Effect.provide(DevTools.layer(`ws://localhost:${port}/?name=demo-app`)), Effect.forkScoped)

const rowText = TreeRow.$match({
  Metric: ({ view }) => view.id,
  Detail: ({ detail }) => `  ${detail.label}`,
})

const paneLines = (pane: MetricsTreePane) =>
  pane.rows.map((row, index) => `${index === pane.cursor ? ">" : " "} ${rowText(row)}`)

const linesAfter = (metrics: MetricsSection, events: ReadonlyArray<MetricsEvent>) =>
  Effect.map(treeAfter(metrics, events), paneLines)

const detailCount = (snapshot: SectionSnapshot) =>
  Array.reduce(snapshot.context.views, 0, (count, view) => count + view.details.length)

const showsDemoMetrics = (snapshot: SectionSnapshot) => snapshot.context.views.length === 3

const LatencyExpanded = [
  "> demo.latency",
  "    Count",
  "    Sum",
  "    Min",
  "    Max",
  "    ≤ 25 ms",
  "    (25, 50] ms",
  "    (50, 75] ms",
  "    (75, 100] ms",
  "    (100, 125] ms",
  "    (125, 150] ms",
  "    > 150 ms",
  "  demo.queue_depth",
  "  demo.requests",
]

const startDemoApp = Effect.gen(function* () {
  const metrics = yield* startMetricsSection
  const port = yield* startListening

  yield* send(metrics.section, listOf(20))
  yield* connectDemo(port)
  yield* reach(metrics.section, showsDemoMetrics)

  return metrics
})

const copyNamed = (name: string) =>
  CommandRequest.cases.Copy.make({
    selected: Option.some({ copy: Option.some({ name, text: name }), location: Result.fail("none") }),
  })

const copiedName = CommandRequest.match({
  Copy: ({ selected }) => Option.flatMap(selected, ({ copy }) => Option.map(copy, ({ name }) => name)),
  Reveal: () => Option.none(),
  Export: () => Option.none(),
  SaveTheme: () => Option.none(),
  Failed: () => Option.none(),
})

const Collapsed = ["> demo.latency", "  demo.queue_depth", "  demo.requests"]

for (const { where, layer } of appLayers) {
  describe(where, () => {
    const it = testEffect(layer)

    describe("metricsMachine", () => {
      it.live(
        "shows the active client's metrics collapsed, sorted by id, with the cursor on the first, named by client",
        () =>
          Effect.gen(function* () {
            const metrics = yield* startDemoApp
            const pane = yield* treeAfter(metrics, [])

            expect(paneLines(pane)).toEqual(Collapsed)
            expect(pane.summary.status).toEqual(PollingStatus.cases.Polling.make({ clientId: ClientId.make(1) }))
            expect([Duration.format(pane.summary.interval), pane.summary.client]).toEqual([
              "500ms",
              Option.some("demo-app"),
            ])
          }),
      )

      it.live("expanding the histogram lists its count, sum, min, max and buckets under it", () =>
        Effect.gen(function* () {
          const metrics = yield* startDemoApp
          const lines = yield* linesAfter(metrics, [{ type: "METRIC.EXPAND" }])

          expect(lines).toEqual(LatencyExpanded)
        }),
      )

      it.live("collapsing from a detail row folds its metric and puts the cursor back on it", () =>
        Effect.gen(function* () {
          const metrics = yield* startDemoApp
          const onDetail = yield* linesAfter(metrics, [{ type: "METRIC.EXPAND" }, ...times(4, { type: "CURSOR.NEXT" })])
          const collapsed = yield* linesAfter(metrics, [{ type: "METRIC.COLLAPSE" }])

          expect(onDetail[4]).toBe(">   Max")
          expect(collapsed).toEqual(Collapsed)
        }),
      )

      it.live("the cursor stops at the first and the last row", () =>
        Effect.gen(function* () {
          const metrics = yield* startDemoApp
          const atBottom = yield* linesAfter(metrics, times(4, { type: "CURSOR.NEXT" }))
          const atTop = yield* linesAfter(metrics, times(4, { type: "CURSOR.PREV" }))

          expect(atBottom).toEqual(["  demo.latency", "  demo.queue_depth", "> demo.requests"])
          expect(atTop).toEqual(Collapsed)
        }),
      )

      it.live("the window scrolls only when the cursor would leave it", () =>
        Effect.gen(function* () {
          const metrics = yield* startDemoApp

          const scrolledDown = yield* linesAfter(metrics, [
            listOf(4),
            { type: "METRIC.EXPAND" },
            ...times(6, { type: "CURSOR.NEXT" }),
          ])

          const withinWindow = yield* linesAfter(metrics, times(2, { type: "CURSOR.PREV" }))
          const scrolledUp = yield* linesAfter(metrics, times(2, { type: "CURSOR.PREV" }))

          expect(scrolledDown).toEqual(["    Min", "    Max", "    ≤ 25 ms", ">   (25, 50] ms"])
          expect(withinWindow).toEqual(["    Min", ">   Max", "    ≤ 25 ms", "    (25, 50] ms"])
          expect(scrolledUp).toEqual([">   Sum", "    Min", "    Max", "    ≤ 25 ms"])
        }),
      )

      it.live("reset clears the rows and pauses polling, and resume polls the client again", () =>
        Effect.gen(function* () {
          const metrics = yield* startDemoApp
          const poller = yield* MetricsPoller

          yield* send(metrics.section, { type: "METRICS.RESET" })
          yield* reach(metrics.section, (snapshot) => PollingStatus.guards.Paused(snapshot.context.status))

          const paused = yield* treeAfter(metrics, [])

          yield* poller.refresh(ClientId.make(1))

          const stillPaused = yield* treeAfter(metrics, [])

          yield* send(metrics.section, { type: "POLLING.RESUME" })
          yield* reach(metrics.section, showsDemoMetrics)

          const resumed = yield* treeAfter(metrics, [])

          expect(paused.summary.status).toEqual(PollingStatus.cases.Paused.make({ clientId: ClientId.make(1) }))
          expect(paused.window.total === 0).toBe(true)
          expect(paneLines(stillPaused)).toEqual([])
          expect(resumed.summary.status).toEqual(PollingStatus.cases.Polling.make({ clientId: ClientId.make(1) }))
          expect(paneLines(resumed)).toEqual(Collapsed)
        }),
      )

      it.effect(
        "slower and faster step the poll interval through 250ms, 500ms, 1s, 2s and 5s and stop at the ends",
        () =>
          Effect.gen(function* () {
            const actor = yield* createEffectActor(metricsMachine)
            const poller = yield* MetricsPoller

            const intervalAfter = Effect.fnUntraced(function* (event: MetricsEvent) {
              yield* transitioned(actor, event)
              yield* reach(actor, (snapshot) => snapshot.matches("idle"))

              const polled = yield* poller.pollInterval.pipe(
                Stream.runHead,
                Effect.flatMap(Effect.fromOption),
                Effect.orDie,
              )

              yield* reach(actor, (snapshot) => Duration.equals(snapshot.context.interval, polled))

              return Duration.format(polled)
            })

            const intervals = yield* Effect.forEach(
              [...times(4, { type: "INTERVAL.SLOWER" }), ...times(5, { type: "INTERVAL.FASTER" })],
              intervalAfter,
              { concurrency: 1 },
            )

            expect(intervals).toEqual(["1s", "2s", "5s", "5s", "2s", "1s", "500ms", "250ms", "250ms"])
          }),
      )

      it.live("the cursor and the window stay on its metric when a new metric arrives above it", () =>
        Effect.gen(function* () {
          const { metrics, app } = yield* startMetricsApp([counter("b.second", 1), counter("c.third", 1)])
          const before = yield* linesAfter(metrics, [listOf(2), { type: "CURSOR.NEXT" }])

          yield* app.report([counter("a.first", 1), counter("b.second", 1), counter("c.third", 1)])
          yield* reach(metrics.section, (snapshot) => snapshot.context.views.length === 3)

          const after = yield* linesAfter(metrics, [])

          expect(before).toEqual(["  b.second", "> c.third"])
          expect(after).toEqual(["  b.second", "> c.third"])
        }),
      )

      it.live("a frequency starts expanded, and collapsing from one of its occurrences puts the cursor on it", () =>
        Effect.gen(function* () {
          const { metrics } = yield* startMetricsApp([
            counter("a.requests", 4),
            frequency("b.status", { "200": 3, "500": 1 }),
          ])

          const expanded = yield* linesAfter(metrics, [])
          const onOccurrence = yield* linesAfter(metrics, times(2, { type: "CURSOR.NEXT" }))
          const collapsed = yield* linesAfter(metrics, [{ type: "METRIC.COLLAPSE" }])

          expect(expanded).toEqual(["> a.requests", "  b.status", "    200", "    500"])
          expect(onOccurrence).toEqual(["  a.requests", "  b.status", ">   200", "    500"])
          expect(collapsed).toEqual(["  a.requests", "> b.status"])
        }),
      )

      it.live("the cursor stays on its occurrence when a new occurrence arrives above it", () =>
        Effect.gen(function* () {
          const { metrics, app } = yield* startMetricsApp([frequency("b.status", { "300": 1 })])
          const before = yield* linesAfter(metrics, [{ type: "CURSOR.NEXT" }])

          yield* app.report([frequency("b.status", { "200": 1, "300": 1 })])
          yield* reach(metrics.section, (snapshot) => detailCount(snapshot) === 2)

          const after = yield* linesAfter(metrics, [])

          expect(before).toEqual(["  b.status", ">   300"])
          expect(after).toEqual(["  b.status", "    200", ">   300"])
        }),
      )

      it.live("expanding the first metric keeps the cursor on it when a new metric arrives above it", () =>
        Effect.gen(function* () {
          const { metrics, app } = yield* startMetricsApp([histogram("s.latency", [10])])
          const before = yield* linesAfter(metrics, [{ type: "METRIC.EXPAND" }])

          yield* app.report([counter("a.first", 1), histogram("s.latency", [10])])
          yield* reach(metrics.section, (snapshot) => snapshot.context.views.length === 2)

          const after = yield* linesAfter(metrics, [])

          expect(Array.take(before, 2)).toEqual(["> s.latency", "    Count"])
          expect(Array.take(after, 3)).toEqual(["  a.first", "> s.latency", "    Count"])
        }),
      )

      it.live("the cursor moves to its metric when its occurrence is no longer reported", () =>
        Effect.gen(function* () {
          const { metrics, app } = yield* startMetricsApp([
            counter("a.requests", 4),
            frequency("b.status", { "200": 3, "300": 1, "500": 1 }),
          ])

          const before = yield* linesAfter(metrics, times(4, { type: "CURSOR.NEXT" }))

          yield* app.report([counter("a.requests", 4), frequency("b.status", { "200": 3, "300": 1 })])
          yield* reach(metrics.section, (snapshot) => detailCount(snapshot) === 2)

          const after = yield* linesAfter(metrics, [])

          expect(before).toEqual(["  a.requests", "  b.status", "    200", "    300", ">   500"])
          expect(after).toEqual(["  a.requests", "> b.status", "    200", "    300"])
        }),
      )

      it.live("the cursor moves past summary quantiles that read the same", () =>
        Effect.gen(function* () {
          const { metrics } = yield* startMetricsApp([
            summary("s", [
              [0.99999, undefined],
              [1, undefined],
            ]),
          ])

          const lines = yield* linesAfter(metrics, [{ type: "METRIC.EXPAND" }, ...times(3, { type: "CURSOR.NEXT" })])

          expect(lines).toEqual(["  s", "    p100", "    p100", ">   Count", "    Sum", "    Min", "    Max"])
        }),
      )

      it.live("the cursor reaches the last bucket past histogram buckets that read the same", () =>
        Effect.gen(function* () {
          const { metrics } = yield* startMetricsApp([histogram("h", [1000.001, 1000.002, 1000.003])])
          const lines = yield* linesAfter(metrics, [{ type: "METRIC.EXPAND" }, ...times(8, { type: "CURSOR.NEXT" })])

          expect(lines).toEqual([
            "  h",
            "    Count",
            "    Sum",
            "    Min",
            "    Max",
            "    ≤ 1,000.01",
            "    (1,000, 1,000.01]",
            "    (1,000, 1,000.01]",
            ">   > 1,000",
          ])
        }),
      )

      it.live("with no active client the pane is idle and empty", () =>
        Effect.gen(function* () {
          const metrics = yield* startMetricsSection
          const pane = yield* treeAfter(metrics, [listOf(10)])

          expect(pane.summary.status).toEqual(PollingStatus.cases.Idle.make({}))
          expect(pane.window.total).toBe(0)
          expect(paneLines(pane)).toEqual([])
        }),
      )

      it.live(
        "the Tree and Charts share one selection: a chart move lands the Tree cursor on that metric, and back",
        () =>
          Effect.gen(function* () {
            const { metrics } = yield* startMetricsApp([
              counter("a.count", 1),
              observedHistogram("b.latency", [[10, 2]], { count: 3, sum: 40 }),
              gauge("c.depth", 4),
            ])

            const onDetail = yield* linesAfter(metrics, [
              { type: "CURSOR.NEXT" },
              { type: "METRIC.EXPAND" },
              { type: "CURSOR.NEXT" },
            ])

            const chartedFromDetail = yield* chartsAfter(metrics, [{ type: "VIEW.SHOWN", view: "charts" }])

            const afterChartNext = yield* linesAfter(metrics, [
              { type: "CHART.NEXT" },
              { type: "VIEW.SHOWN", view: "tree" },
            ])

            const afterChartPrev = yield* linesAfter(metrics, [{ type: "CHART.PREV" }])

            expect([Array.filter(onDetail, (line) => line.startsWith(">")), chartedFromDetail.window.selected]).toEqual(
              [[">   Count"], Option.some(1)],
            )
            expect(Array.filter(afterChartNext, (line) => line.startsWith(">"))).toEqual(["> c.depth"])
            expect(Array.filter(afterChartPrev, (line) => line.startsWith(">"))).toEqual(["> b.latency"])
          }),
      )

      it.effect(
        "requests its views answer out of order reach the command queue in the order the section relayed them",
        () =>
          Effect.gen(function* () {
            const actor = yield* createEffectActor(metricsMachine)
            const requests = yield* CommandRequests

            yield* sendAll(actor, times(1001, { type: "VIEW.COMMAND", command: { type: "VALUE.COPY" } }))
            yield* sendAll(
              actor,
              Array.map([...Array.range(1, 999), 0, 1000], (seq) => ({
                type: "REQUEST.READY" as const,
                seq,
                request: copyNamed(`${seq}`),
              })),
            )

            const submitted = yield* Effect.replicateEffect(requests.next, 1001)

            expect(Array.getSomes(Array.map(submitted, copiedName))).toEqual(
              Array.map(Array.range(0, 1000), (seq) => `${seq}`),
            )
          }),
      )
    })
  })
}
