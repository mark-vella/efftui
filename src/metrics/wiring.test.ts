import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Stream from "effect/Stream"
import * as String from "effect/String"
import * as DevTools from "effect/devtools/DevTools"

import { CommandRequest, CommandRequests } from "@efftui/commands/CommandRequests.ts"
import { demo } from "@efftui/demo/program.ts"
import { ClientId } from "@efftui/devtools/domain.ts"
import type { CommandId } from "@efftui/keymap/keybind.ts"
import * as TestComponent from "@efftui/testing/component.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import * as MetricsApp from "@efftui/testing/metrics-app.ts"
import * as MetricsSection from "@efftui/testing/metrics-section.ts"
import { appLayers } from "@efftui/testing/remote-session.ts"

import { MetricsPoller } from "./poller.ts"
import { PollingStatus } from "./polling.ts"
import { TreeRow } from "./tree.ts"
import type { MetricsTreePane } from "./views/tree/pane.ts"
import type { MetricsModel } from "./wiring.ts"

const times = (count: number, command: CommandId) => Array.replicate(command, count)

const connectDemo = (port: number) =>
  demo.pipe(Effect.provide(DevTools.layer(`ws://localhost:${port}/?name=demo-app`)), Effect.forkScoped)

const rowText = TreeRow.$match({
  Metric: (row) => row.view.id,
  Detail: (row) => `  ${row.detail.label}`,
})

const paneLines = (pane: MetricsTreePane) =>
  Array.map(pane.rows, (row, index) => `${index === pane.cursor ? ">" : " "} ${rowText(row)}`)

const linesAfter = (metrics: MetricsSection.MountedSection, commands: ReadonlyArray<CommandId>) =>
  MetricsSection.treeAfter(metrics, commands).pipe(Effect.map(paneLines))

const detailCount = (model: MetricsModel) =>
  Array.reduce(model.facts.views, 0, (count, view) => count + view.details.length)

const showsDemoMetrics = (model: MetricsModel) => model.facts.views.length === 3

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
  const metrics = yield* MetricsSection.mountMetricsSection
  const port = yield* MetricsSection.startListening

  yield* MetricsSection.listRows(metrics, 20)
  yield* connectDemo(port)
  yield* TestComponent.reach(metrics, showsDemoMetrics)

  return metrics
})

const requestLabel = CommandRequest.match({
  Copy: (request) =>
    request.selected.pipe(
      Option.flatMap((selected) => selected.copy),
      Option.match({ onNone: () => "copy nothing", onSome: (copied) => `copy ${copied.name}` }),
    ),
  Reveal: () => "reveal",
  Export: () => "export",
  SaveTheme: () => "save theme",
  Failed: () => "failed",
})

const firstRequestHeldUntil = (gate: Deferred.Deferred<void>) =>
  Layer.effect(
    CommandRequests,
    Effect.gen(function* () {
      const requests = yield* CommandRequests
      const made = yield* Ref.make(0)

      return CommandRequests.of({
        ...requests,
        request: Effect.fn("CommandRequests.request")(function* (request) {
          const before = yield* Ref.getAndUpdate(made, (count) => count + 1)

          if (before === 0) {
            yield* Deferred.await(gate)
          }

          yield* requests.request(request)
        }),
      })
    }),
  )

const polledInterval = MetricsPoller.use((poller) =>
  poller.pollInterval.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption), Effect.orDie),
)

const Collapsed = ["> demo.latency", "  demo.queue_depth", "  demo.requests"]

for (const { where, layer } of appLayers) {
  describe(where, () => {
    const layerWithHost = TestComponent.componentHost.pipe(Layer.provideMerge(layer))
    const it = testEffect(layerWithHost)

    it.live(
      "shows the active client's metrics collapsed, sorted by id, with the cursor on the first, named by client",
      () =>
        Effect.gen(function* () {
          const metrics = yield* startDemoApp
          const pane = yield* MetricsSection.treeAfter(metrics, [])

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
        const lines = yield* linesAfter(metrics, ["metric.expand"])

        expect(lines).toEqual(LatencyExpanded)
      }),
    )

    it.live("collapsing from a detail row folds its metric and puts the cursor back on it", () =>
      Effect.gen(function* () {
        const metrics = yield* startDemoApp
        const onDetail = yield* linesAfter(metrics, ["metric.expand", ...times(4, "metric.next")])
        const collapsed = yield* linesAfter(metrics, ["metric.collapse"])

        expect(onDetail[4]).toBe(">   Max")
        expect(collapsed).toEqual(Collapsed)
      }),
    )

    it.live("the cursor stops at the first and the last row", () =>
      Effect.gen(function* () {
        const metrics = yield* startDemoApp
        const atBottom = yield* linesAfter(metrics, times(4, "metric.next"))
        const atTop = yield* linesAfter(metrics, times(4, "metric.prev"))

        expect(atBottom).toEqual(["  demo.latency", "  demo.queue_depth", "> demo.requests"])
        expect(atTop).toEqual(Collapsed)
      }),
    )

    it.live("the window scrolls only when the cursor would leave it", () =>
      Effect.gen(function* () {
        const metrics = yield* startDemoApp

        yield* MetricsSection.listRows(metrics, 4)

        const scrolledDown = yield* linesAfter(metrics, ["metric.expand", ...times(6, "metric.next")])

        const withinWindow = yield* linesAfter(metrics, times(2, "metric.prev"))
        const scrolledUp = yield* linesAfter(metrics, times(2, "metric.prev"))

        expect(scrolledDown).toEqual(["    Min", "    Max", "    ≤ 25 ms", ">   (25, 50] ms"])
        expect(withinWindow).toEqual(["    Min", ">   Max", "    ≤ 25 ms", "    (25, 50] ms"])
        expect(scrolledUp).toEqual([">   Sum", "    Min", "    Max", "    ≤ 25 ms"])
      }),
    )

    it.live("reset clears the rows and pauses polling, and resume polls the client again", () =>
      Effect.gen(function* () {
        const metrics = yield* startDemoApp
        const poller = yield* MetricsPoller

        yield* TestComponent.press("metrics.reset")
        yield* TestComponent.reach(metrics, (model) => PollingStatus.guards.Paused(model.facts.status))

        const paused = yield* MetricsSection.treeAfter(metrics, [])

        yield* poller.refresh(ClientId.make(1))

        const stillPaused = yield* MetricsSection.treeAfter(metrics, [])

        yield* TestComponent.press("metrics.resume")
        yield* TestComponent.reach(metrics, showsDemoMetrics)

        const resumed = yield* MetricsSection.treeAfter(metrics, [])

        expect(paused.summary.status).toEqual(PollingStatus.cases.Paused.make({ clientId: ClientId.make(1) }))
        expect(paused.window.total === 0).toBe(true)
        expect(paneLines(stillPaused)).toEqual([])
        expect(resumed.summary.status).toEqual(PollingStatus.cases.Polling.make({ clientId: ClientId.make(1) }))
        expect(paneLines(resumed)).toEqual(Collapsed)
      }),
    )

    it.effect("slower and faster step the poll interval through 250ms, 500ms, 1s, 2s and 5s and stop at the ends", () =>
      Effect.gen(function* () {
        const metrics = yield* MetricsSection.mountMetricsSection

        const intervalAfter = Effect.fnUntraced(function* (command: CommandId) {
          yield* TestComponent.press(command)
          yield* TestComponent.reach(metrics, (model) => !model.writing)

          const polled = yield* polledInterval

          yield* TestComponent.reach(metrics, (model) => Duration.equals(model.facts.interval, polled))

          return Duration.format(polled)
        })

        const intervals = yield* Effect.forEach(
          [...times(4, "metrics.slower"), ...times(5, "metrics.faster")],
          intervalAfter,
          { concurrency: 1 },
        )

        expect(intervals).toEqual(["1s", "2s", "5s", "5s", "2s", "1s", "500ms", "250ms", "250ms"])
      }),
    )

    it.live("resume in the same read as a reset is ignored, and polling stays paused", () =>
      Effect.gen(function* () {
        const metrics = yield* startDemoApp
        const poller = yield* MetricsPoller

        yield* TestComponent.press("metrics.reset", "metrics.resume")
        yield* TestComponent.reach(metrics, (model) => !model.writing)

        const polled = yield* poller.current

        expect(polled.status).toEqual(PollingStatus.cases.Paused.make({ clientId: ClientId.make(1) }))
      }),
    )

    it.effect("faster in the same read as slower is ignored, and the interval is the slower one", () =>
      Effect.gen(function* () {
        const metrics = yield* MetricsSection.mountMetricsSection

        yield* TestComponent.press("metrics.slower", "metrics.faster")
        yield* TestComponent.reach(metrics, (model) => !model.writing)

        const interval = yield* polledInterval

        expect(Duration.format(interval)).toBe("1s")
      }),
    )

    it.live("the cursor and the window stay on its metric when a new metric arrives above it", () =>
      Effect.gen(function* () {
        const { section: metrics, app } = yield* MetricsSection.startMetricsApp([
          MetricsApp.counter("b.second", 1),
          MetricsApp.counter("c.third", 1),
        ])

        yield* MetricsSection.listRows(metrics, 2)

        const before = yield* linesAfter(metrics, ["metric.next"])

        yield* app.report([
          MetricsApp.counter("a.first", 1),
          MetricsApp.counter("b.second", 1),
          MetricsApp.counter("c.third", 1),
        ])
        yield* TestComponent.reach(metrics, (model) => model.facts.views.length === 3)

        const after = yield* linesAfter(metrics, [])

        expect(before).toEqual(["  b.second", "> c.third"])
        expect(after).toEqual(["  b.second", "> c.third"])
      }),
    )

    it.live("a frequency starts expanded, and collapsing from one of its occurrences puts the cursor on it", () =>
      Effect.gen(function* () {
        const { section: metrics } = yield* MetricsSection.startMetricsApp([
          MetricsApp.counter("a.requests", 4),
          MetricsApp.frequency("b.status", { "200": 3, "500": 1 }),
        ])

        const expanded = yield* linesAfter(metrics, [])
        const onOccurrence = yield* linesAfter(metrics, times(2, "metric.next"))
        const collapsed = yield* linesAfter(metrics, ["metric.collapse"])

        expect(expanded).toEqual(["> a.requests", "  b.status", "    200", "    500"])
        expect(onOccurrence).toEqual(["  a.requests", "  b.status", ">   200", "    500"])
        expect(collapsed).toEqual(["  a.requests", "> b.status"])
      }),
    )

    it.live("the cursor stays on its occurrence when a new occurrence arrives above it", () =>
      Effect.gen(function* () {
        const { section: metrics, app } = yield* MetricsSection.startMetricsApp([
          MetricsApp.frequency("b.status", { "300": 1 }),
        ])

        const before = yield* linesAfter(metrics, ["metric.next"])

        yield* app.report([MetricsApp.frequency("b.status", { "200": 1, "300": 1 })])
        yield* TestComponent.reach(metrics, (model) => detailCount(model) === 2)

        const after = yield* linesAfter(metrics, [])

        expect(before).toEqual(["  b.status", ">   300"])
        expect(after).toEqual(["  b.status", "    200", ">   300"])
      }),
    )

    it.live("expanding the first metric keeps the cursor on it when a new metric arrives above it", () =>
      Effect.gen(function* () {
        const { section: metrics, app } = yield* MetricsSection.startMetricsApp([
          MetricsApp.histogram("s.latency", [10]),
        ])

        const before = yield* linesAfter(metrics, ["metric.expand"])

        yield* app.report([MetricsApp.counter("a.first", 1), MetricsApp.histogram("s.latency", [10])])
        yield* TestComponent.reach(metrics, (model) => model.facts.views.length === 2)

        const after = yield* linesAfter(metrics, [])

        expect(Array.take(before, 2)).toEqual(["> s.latency", "    Count"])
        expect(Array.take(after, 3)).toEqual(["  a.first", "> s.latency", "    Count"])
      }),
    )

    it.live("the cursor moves to its metric when its occurrence is no longer reported", () =>
      Effect.gen(function* () {
        const { section: metrics, app } = yield* MetricsSection.startMetricsApp([
          MetricsApp.counter("a.requests", 4),
          MetricsApp.frequency("b.status", { "200": 3, "300": 1, "500": 1 }),
        ])

        const before = yield* linesAfter(metrics, times(4, "metric.next"))

        yield* app.report([
          MetricsApp.counter("a.requests", 4),
          MetricsApp.frequency("b.status", { "200": 3, "300": 1 }),
        ])
        yield* TestComponent.reach(metrics, (model) => detailCount(model) === 2)

        const after = yield* linesAfter(metrics, [])

        expect(before).toEqual(["  a.requests", "  b.status", "    200", "    300", ">   500"])
        expect(after).toEqual(["  a.requests", "> b.status", "    200", "    300"])
      }),
    )

    it.live("the cursor moves past summary quantiles that read the same", () =>
      Effect.gen(function* () {
        const { section: metrics } = yield* MetricsSection.startMetricsApp([
          MetricsApp.summary("s", [
            [0.99999, undefined],
            [1, undefined],
          ]),
        ])

        const lines = yield* linesAfter(metrics, ["metric.expand", ...times(3, "metric.next")])

        expect(lines).toEqual(["  s", "    p100", "    p100", ">   Count", "    Sum", "    Min", "    Max"])
      }),
    )

    it.live("the cursor reaches the last bucket past histogram buckets that read the same", () =>
      Effect.gen(function* () {
        const { section: metrics } = yield* MetricsSection.startMetricsApp([
          MetricsApp.histogram("h", [1000.001, 1000.002, 1000.003]),
        ])

        const lines = yield* linesAfter(metrics, ["metric.expand", ...times(8, "metric.next")])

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
        const metrics = yield* MetricsSection.mountMetricsSection

        yield* MetricsSection.listRows(metrics, 10)

        const pane = yield* MetricsSection.treeAfter(metrics, [])

        expect(pane.summary.status).toEqual(PollingStatus.cases.Idle.make({}))
        expect(pane.window.total).toBe(0)
        expect(paneLines(pane)).toEqual([])
      }),
    )

    it.live(
      "the Tree and Charts share one selection: a chart move lands the Tree cursor on that metric, and back",
      () =>
        Effect.gen(function* () {
          const { section: metrics } = yield* MetricsSection.startMetricsApp([
            MetricsApp.counter("a.count", 1),
            MetricsApp.observedHistogram("b.latency", [[10, 2]], { count: 3, sum: 40 }),
            MetricsApp.gauge("c.depth", 4),
          ])

          const onDetail = yield* linesAfter(metrics, ["metric.next", "metric.expand", "metric.next"])

          yield* MetricsSection.showView(metrics, "charts")

          const chartedFromDetail = yield* MetricsSection.chartsAfter(metrics, [])

          yield* TestComponent.press("chart.next")
          yield* MetricsSection.showView(metrics, "tree")

          const afterChartNext = yield* linesAfter(metrics, [])

          const afterChartPrev = yield* linesAfter(metrics, ["chart.prev"])

          expect([Array.filter(onDetail, String.startsWith(">")), chartedFromDetail.window.selected]).toEqual([
            [">   Count"],
            Option.some(1),
          ])
          expect(Array.filter(afterChartNext, String.startsWith(">"))).toEqual(["> c.depth"])
          expect(Array.filter(afterChartPrev, String.startsWith(">"))).toEqual(["> b.latency"])
        }),
    )

    for (const view of ["tree", "charts"] as const) {
      it.live(`the ${view} view stops answering copies while the section is hidden, and goes on when it shows`, () =>
        Effect.gen(function* () {
          const { section } = yield* MetricsSection.startMetricsApp([
            MetricsApp.counter("a.first", 1),
            MetricsApp.counter("b.second", 2),
          ])

          const requests = yield* CommandRequests

          section.setProps({ view, focus: "main", active: false })
          yield* TestComponent.reach(section, (model) => model.shown === view)
          yield* TestComponent.press("selection.copy", "metric.next")
          section.setProps({ view, focus: "main", active: true })
          yield* TestComponent.press("selection.copy")

          const copied = yield* requests.next.pipe(Effect.map(requestLabel))

          expect(copied).toBe("copy b.second")
        }),
      )
    }

    it.effect("a view that crashes says so in its place, and the other view keeps working", () =>
      Effect.gen(function* () {
        const section = yield* MetricsSection.mountMetricsSection

        yield* MetricsSection.crashTree(section)
        yield* TestComponent.reach(section, (model) => model.shown === "tree")

        const crashed = section.text()

        yield* MetricsSection.showView(section, "charts")
        yield* TestComponent.reach(section, (model) => model.shown === "charts")

        const charts = section.text()

        expect(crashed).toContain("This pane crashed. Restart efftui to get it back.")
        expect(charts).toContain("sparkline")
        expect(charts).not.toContain("This pane crashed")
      }),
    )

    it.live("a copy that takes long holds back the copy and the reveal its view asked for after it", () =>
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>()

        const requested = yield* Effect.gen(function* () {
          const { section } = yield* MetricsSection.startMetricsApp([
            MetricsApp.counter("a.first", 1),
            MetricsApp.counter("b.second", 2),
          ])

          const requests = yield* CommandRequests

          yield* TestComponent.press("selection.copy", "metric.next", "selection.copy", "selection.reveal")
          yield* TestComponent.reach(section, () => true)
          yield* Deferred.succeed(gate, undefined)

          return yield* Effect.replicateEffect(requests.next, 3)
        }).pipe(Effect.scoped, Effect.provide(firstRequestHeldUntil(gate).pipe(Layer.provideMerge(layerWithHost))))

        expect(Array.map(requested, requestLabel)).toEqual(["copy a.first", "copy b.second", "reveal"])
      }),
    )
  })
}
