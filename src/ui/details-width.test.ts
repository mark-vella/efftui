import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Record from "effect/Record"
import * as DevToolsSchema from "effect/devtools/DevToolsSchema"

import * as Panel from "@efftui/debug/panel.ts"
import * as PauseNotices from "@efftui/debug/pause.ts"
import * as DebugTree from "@efftui/debug/tree.ts"
import { breakpointsDetails } from "@efftui/debug/views/breakpoints/pane.ts"
import { contextDetails } from "@efftui/debug/views/context/pane.ts"
import { fibersDetails } from "@efftui/debug/views/fibers/pane.ts"
import { spanStackDetails } from "@efftui/debug/views/stack/pane.ts"
import * as EffectDebugger from "@efftui/debugger/EffectDebugger.ts"
import { jsonLiteral } from "@efftui/debugger/json-literal.ts"
import { noHistory, recordSnapshot } from "@efftui/metrics/history.ts"
import { toMetricViews } from "@efftui/metrics/metric-view.ts"
import { metricDetails, noMetricDetails } from "@efftui/metrics/views/tree/pane.ts"
import * as MetricsApp from "@efftui/testing/metrics-app.ts"
import { operations } from "@efftui/tracer/OperationStats.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { TraceScope } from "@efftui/tracer/TraceScope.ts"
import * as SpanDetails from "@efftui/tracer/details.ts"
import * as TracerFixtures from "@efftui/tracer/fixtures.ts"
import { flameGraph } from "@efftui/tracer/views/flame/FlameGraph.ts"
import { flameDetails } from "@efftui/tracer/views/flame/details.ts"
import * as LatencyGrid from "@efftui/tracer/views/heatmap/LatencyGrid.ts"
import { cellDetails, noCellDetails } from "@efftui/tracer/views/heatmap/details.ts"
import { noOperationDetails, operationDetails } from "@efftui/tracer/views/operations/details.ts"

import * as Details from "./details.ts"
import { cellWidth, displayText } from "./display-text.ts"
import * as LayoutBudget from "./layout-budget.ts"

const treeOf = (messages: ReadonlyArray<SpanTree.Telemetry>) =>
  Array.reduce(messages, SpanTree.empty, TracerFixtures.ingestReported)

const ended = (name: string, durations: ReadonlyArray<number>, end = 0) =>
  treeOf(
    Array.map(durations, (nanos, index) =>
      TracerFixtures.span({
        spanId: `${name}-${index}`,
        name,
        status: TracerFixtures.succeededBetween(
          `${end + index * 1_000_000_000}`,
          `${end + index * 1_000_000_000 + nanos}`,
        ),
      }),
    ),
  )

const running = (name: string, count: number) =>
  treeOf(
    Array.makeBy(count, (index) =>
      TracerFixtures.span({ spanId: `${name}-${index}`, name, status: TracerFixtures.startedAt(`${index}`) }),
    ),
  )

const lastSeen = (name: string, count: number) =>
  SpanTree.departed(running(name, count), TracerFixtures.fixtureClient, 5_000_000n)

const firstOperation = (tree: SpanTree.SpanTree) => operationDetails(Array.getUnsafe(operations(tree), 0))

const spanOf = (tree: SpanTree.SpanTree, spanId: string, now = 0n) =>
  Option.getOrThrow(SpanDetails.spanDetails(tree, spanId, now))

const waterfallSpanOf = (tree: SpanTree.SpanTree, spanId: string, now = 0n) =>
  Option.getOrThrow(SpanDetails.spanDetails(tree, spanId, now, Option.some(SpanDetails.Origin.TraceRoot({ at: 0n }))))

const nested = (calls: {
  readonly name: string
  readonly child: string
  readonly overlapping: boolean
  readonly millis?: number | undefined
}) => {
  const { name, child, overlapping, millis = 10 } = calls

  return treeOf([
    TracerFixtures.span({ spanId: name, name, status: TracerFixtures.succeededBetween("0", `${millis * 1_000_000}`) }),
    ...Array.map([0, 1], (index) =>
      TracerFixtures.span({
        spanId: `${child}-${index}`,
        name: child,
        status: overlapping
          ? TracerFixtures.succeededBetween(`${index * 1_000_000}`, "9000000")
          : TracerFixtures.succeededBetween(`${index * 3_000_000}`, `${index * 3_000_000 + 2_000_000}`),
        parent: TracerFixtures.someParent(TracerFixtures.spanJson({ spanId: name, name })),
      }),
    ),
  ])
}

const halfRunning = (calls: { readonly name: string; readonly child: string; readonly millis: number }) => {
  const { name, child, millis } = calls

  return treeOf([
    TracerFixtures.span({ spanId: name, name, status: TracerFixtures.succeededBetween("0", `${millis * 1_000_000}`) }),
    TracerFixtures.span({
      spanId: `${child}-ended`,
      name: child,
      status: TracerFixtures.succeededBetween("1000000", "2000000"),
      parent: TracerFixtures.someParent(TracerFixtures.spanJson({ spanId: name, name })),
    }),
    TracerFixtures.span({
      spanId: `${child}-running`,
      name: child,
      status: TracerFixtures.startedAt("3000000"),
      parent: TracerFixtures.someParent(TracerFixtures.spanJson({ spanId: name, name })),
    }),
  ])
}

const flameOf = (tree: SpanTree.SpanTree, scope: TraceScope, path: ReadonlyArray<string>) =>
  flameDetails(tree, scope, flameGraph(tree, scope, 20_000_000n).root, path, narrowestBesideColumns)

const everyTrace = TraceScope.cases.AllTraces.make({})

const gridOf = (tree: SpanTree.SpanTree) =>
  Option.getOrThrow(LatencyGrid.grid(LatencyGrid.endedSpans(tree), { columns: 6, rows: 4 }, LatencyGrid.allNames))

const busiestCell = (tree: SpanTree.SpanTree) => {
  const grid = gridOf(tree)

  return cellDetails(grid, LatencyGrid.summary(grid, grid.busiest))
}

const emptyCell = (tree: SpanTree.SpanTree) => {
  const grid = gridOf(tree)
  const cells = Array.flatMap(grid.bands, (_, band) => Array.makeBy(grid.time.columns, (column) => ({ column, band })))
  const empty = Option.getOrThrow(Array.findFirst(cells, (cell) => LatencyGrid.countAt(grid, cell) === 0))

  return cellDetails(grid, LatencyGrid.summary(grid, empty))
}

const failed = (span: { readonly name: string; readonly error: string; readonly message: string }) =>
  treeOf([
    TracerFixtures.span({
      spanId: span.name,
      name: span.name,
      status: TracerFixtures.failedWith("0", "2000000", [TracerFixtures.failReason(span.error, span.message)]),
    }),
  ])

const external = (spanId: string) =>
  treeOf([
    TracerFixtures.span({
      spanId: `${spanId}-child`,
      name: "child",
      parent: TracerFixtures.someParent(TracerFixtures.externalSpanJson(spanId)),
    }),
  ])

const metricOf = (metric: DevToolsSchema.Metric) => {
  const snapshot = DevToolsSchema.MetricsSnapshot.make({ metrics: [metric] })
  const view = Array.getUnsafe(toMetricViews(snapshot), 0)
  const history = recordSnapshot(noHistory, snapshot, DateTime.makeUnsafe(0))

  return metricDetails(
    view,
    Record.get(history, view.key),
    { client: Option.none(), interval: Duration.millis(500), lastPoll: Option.some(DateTime.makeUnsafe(0)) },
    narrowestBesideColumns,
  )
}

const bodies = Array.flatMap(Array.range(1, 400), (columns) => [
  { columns, rows: 12 },
  { columns, rows: 40 },
])

const narrowestBesideColumns = Function.pipe(
  bodies,
  Array.flatMap((body) =>
    Array.map(["row", "cell", "debug"] satisfies ReadonlyArray<LayoutBudget.DetailsKind>, (kind) =>
      LayoutBudget.split(body, kind),
    ),
  ),
  Array.filter((layout) => layout.beside),
  Array.map((layout) => LayoutBudget.detailsArea(layout).columns),
  Array.reduce(Infinity, Number.min),
)

const debugBody = Option.getOrThrow(
  Array.findFirst(bodies, (body) => {
    const layout = LayoutBudget.split(body, "debug")

    return layout.beside && LayoutBudget.detailsArea(layout).columns === narrowestBesideColumns
  }),
)

const at = { path: "/home/someone/projects/shop/src/payment/authorize.ts", line: 84, column: 12 }

const fiberRecord = (id: number, current: boolean): EffectDebugger.FiberRecord => ({
  id: EffectDebugger.FiberId.make(id),
  current,
  interruptible: id % 2 === 0,
  interrupted: id > 10,
  children: [EffectDebugger.FiberId.make(id + 1)],
  firstSeenAt: DateTime.makeUnsafe(id * 1000),
  seenFor: Duration.millis(id * 37),
  span: Option.some(`span.${id}`),
  location: Option.some({ ...at, line: id }),
})

const facts = (
  notice: PauseNotices.PauseNotice,
  current: PauseNotices.CurrentFiber = PauseNotices.CurrentFiber.cases.Current.make({ fiber: fiberRecord(14, true) }),
) => ({ notice, current, heldElsewhere: false }) satisfies PauseNotices.DebugFacts

const defect = facts(PauseNotices.PauseNotice.cases.Defect.make({ location: Option.some(at) }))

const stopped = facts(
  PauseNotices.PauseNotice.cases.Stopped.make({ reason: "other", location: Option.some(at), transpiled: false }),
)

const debugContext = (
  roots: ReadonlyArray<DebugTree.TreeNode>,
  shown: PauseNotices.DebugFacts,
  expanded: ReadonlyArray<string> = [],
) =>
  ({
    ...Panel.startingPanel,
    tree: { ...DebugTree.treeOf(roots), expanded },
    body: debugBody,
    facts: shown,
  }) satisfies Panel.PanelContext

const service = (name: string, value: string) =>
  DebugTree.node({
    key: `context/${name}`,
    label: name,
    detail: value,
    children: DebugTree.NodeChildren.cases.Remote.make({ objectId: EffectDebugger.RemoteObjectId.make(name) }),
  })

const contextOf = (
  roots: ReadonlyArray<DebugTree.TreeNode>,
  shown: PauseNotices.DebugFacts,
  phase: Panel.PanelPhase = "captured",
) => contextDetails({ context: debugContext(roots, shown), phase })

const spanFrame = (name: string, index: number) =>
  DebugTree.node({
    key: `span/${index}`,
    label: name,
    detail: "authorize.ts:84:12",
    children: DebugTree.nested([
      DebugTree.node({ key: `span/${index}/0`, label: `${name}.attempt`, detail: `${index}` }),
    ]),
    subject: DebugTree.NodeSubject.cases.Span.make({
      spanId: `${index}`.repeat(16),
      traceId: `${index}`.repeat(32),
      location: Option.some(at),
    }),
  })

const stackOf = (
  frames: ReadonlyArray<DebugTree.TreeNode>,
  roots: ReadonlyArray<DebugTree.TreeNode>,
  shown: PauseNotices.DebugFacts,
) =>
  spanStackDetails({
    context: {
      ...debugContext(roots, shown),
      frames,
      ignoreList: ["Effect.*", "HttpRouter.*"],
      ignoreListEnabled: true,
    },
    phase: "captured",
  })

const fiberRow = (record: EffectDebugger.FiberRecord) =>
  DebugTree.node({
    key: `fibers/fiber/${record.id}`,
    label: `Fiber#${record.id}`,
    detail: "span",
    children: DebugTree.leaf,
    subject: DebugTree.NodeSubject.cases.Fiber.make({ fiber: record }),
  })

const fibersOf = (record: EffectDebugger.FiberRecord, shown: PauseNotices.DebugFacts) =>
  fibersDetails({ context: debugContext([fiberRow(record)], shown), phase: "captured" })

const toggleRow = DebugTree.node({
  key: "pause-on-defects",
  label: "☑ Pause debug on defects",
  detail: "",
  children: DebugTree.leaf,
  subject: DebugTree.NodeSubject.cases.PauseOnDefects.make({}),
})

const breakpointsOf = (roots: ReadonlyArray<DebugTree.TreeNode>, shown: PauseNotices.DebugFacts, cursor = 0) =>
  breakpointsDetails({
    context: {
      ...debugContext(roots, shown),
      tree: { ...DebugTree.treeOf(roots), cursor },
      attachment: Option.none(),
      pauseOnDefects: Option.some(true),
      toggleRequested: false,
      reveal: Option.some({ location: Option.some(at), values: Array.drop(roots, 1) }),
    },
    phase: "captured",
  })

const externalSpan = (index: number) =>
  DebugTree.node({
    key: `span/x${index}`,
    label: "external span",
    detail: `x${index}`,
    children: DebugTree.leaf,
    subject: DebugTree.NodeSubject.cases.ExternalSpan.make({ spanId: `x${index}`, traceId: `t${index}` }),
  })

const externalOf = (index: number) => stackOf([externalSpan(index)], [externalSpan(index)], stopped)

const debugCases: ReadonlyArray<Case> = [
  {
    name: "a service in the paused fiber's context",
    views: [
      contextOf([service("app/PaymentGateway", "Object")], stopped),
      contextOf([service("effect/Clock", "ClockImpl")], defect),
    ],
  },
  {
    name: "a debug pane with no session, running or failed",
    views: [
      contextOf([], facts(PauseNotices.PauseNotice.cases.Detached.make({ agentEnded: Option.none() })), "waiting"),
      contextOf(
        [],
        facts(
          PauseNotices.PauseNotice.cases.Detached.make({ agentEnded: Option.none() }),
          PauseNotices.CurrentFiber.cases.Unread.make({}),
        ),
        "waiting",
      ),
    ],
  },
  {
    name: "a running program",
    views: [
      contextOf([], facts(PauseNotices.PauseNotice.cases.Running.make({ dialect: Option.some("WebKit") })), "waiting"),
      contextOf(
        [],
        facts(
          PauseNotices.PauseNotice.cases.Running.make({ dialect: Option.some("WebKit") }),
          PauseNotices.CurrentFiber.cases.Unread.make({}),
        ),
        "waiting",
      ),
    ],
  },
  {
    name: "a failed debug session",
    views: [
      contextOf(
        [],
        facts(
          PauseNotices.PauseNotice.cases.Failed.make({
            problem: Option.some("socket closed"),
            remedy: "StartDebuggee",
          }),
        ),
        "waiting",
      ),
      contextOf(
        [],
        facts(PauseNotices.PauseNotice.cases.Failed.make({ problem: Option.some("bad URL"), remedy: "StartDebuggee" })),
        "waiting",
      ),
    ],
  },
  {
    name: "a pause outside any fiber",
    views: [contextOf([], stopped), contextOf([], defect)],
  },
  {
    name: "the innermost span at a defect",
    views: [
      stackOf([spanFrame("Http.send", 1)], [spanFrame("Http.send", 1)], defect),
      stackOf(
        [spanFrame("Payment.authorize", 2), spanFrame("Checkout", 3)],
        [spanFrame("Payment.authorize", 2)],
        defect,
      ),
    ],
  },
  {
    name: "an outer span",
    views: [
      stackOf([spanFrame("Http.send", 1), spanFrame("Checkout", 3)], [spanFrame("Checkout", 3)], stopped),
      stackOf([spanFrame("Pay", 2), spanFrame("Order", 4), spanFrame("Cart", 5)], [spanFrame("Cart", 5)], defect),
    ],
  },
  {
    name: "an external span",
    views: [externalOf(1), externalOf(2)],
  },
  {
    name: "a fiber",
    views: [fibersOf(fiberRecord(14, true), defect), fibersOf(fiberRecord(3, false), stopped)],
  },
  {
    name: "the pause on defects setting",
    views: [
      breakpointsOf([toggleRow], stopped),
      breakpointsOf([toggleRow, service("Fiber Defect", "Error: boom")], defect),
    ],
  },
  {
    name: "a revealed defect value",
    views: [
      breakpointsOf([toggleRow, service("Fiber Defect", "Error: boom\n    at pay (a.ts:1:2)")], defect, 1),
      breakpointsOf([toggleRow, service("Fiber Defect", "PaymentDeclined")], defect, 1),
    ],
  },
]

type Case = {
  readonly name: string
  readonly views: readonly [Details.DetailsView, Details.DetailsView]
}

const cases: ReadonlyArray<Case> = [
  {
    name: "a heatmap cell with spans",
    views: [busiestCell(ended("cache.hit", [1000, 1000, 40_000_000])), busiestCell(ended("db.query", [5, 9_000_000]))],
  },
  {
    name: "an empty heatmap cell",
    views: [emptyCell(ended("cache.hit", [1000, 40_000_000])), emptyCell(ended("db.query", [7, 9_000_000, 30]))],
  },
  { name: "no heatmap cell", views: [noCellDetails, noCellDetails] },
  {
    name: "an operation with positive durations",
    views: [firstOperation(ended("step", [10, 10, 100])), firstOperation(ended("render", [20, 300, 5000, 7]))],
  },
  {
    name: "an operation with durations of 0 or less",
    views: [firstOperation(ended("step", [0, 0, 100])), firstOperation(ended("render", [-10, 5, 300, 9]))],
  },
  {
    name: "an operation with durations in the open last bucket",
    views: [
      firstOperation(ended("export", [2_000_000_000_000, 2_000_000_000_000, 100])),
      firstOperation(ended("backup", [1_500_000_000_000, 3_000_000_000_000, 4_000_000_000_000, 5])),
    ],
  },
  {
    name: "an operation with no ended span",
    views: [firstOperation(running("busy", 1)), firstOperation(running("idle", 3))],
  },
  { name: "no operation", views: [noOperationDetails, noOperationDetails] },
  {
    name: "a span compared with positive durations",
    views: [spanOf(ended("step", [10, 10, 100]), "step-0"), spanOf(ended("render", [20, 300, 5000]), "render-1")],
  },
  {
    name: "a span compared with durations of 0 or less",
    views: [spanOf(ended("step", [0, 0, 100]), "step-0"), spanOf(ended("render", [-10, 5, 300]), "render-2")],
  },
  {
    name: "a span compared with durations in the open last bucket",
    views: [
      spanOf(ended("export", [2_000_000_000_000, 2_000_000_000_000, 2_000_000_000_000, 100]), "export-3"),
      spanOf(ended("backup", [5_000_000_000_000, 3_000_000_000_000, 4_000_000_000_000, 9]), "backup-0"),
    ],
  },
  {
    name: "a failed span",
    views: [
      spanOf(failed({ name: "pay", error: "PaymentDeclined", message: "no funds" }), "pay"),
      spanOf(failed({ name: "ship", error: "TypeError", message: "x" }), "ship"),
    ],
  },
  {
    name: "a running span",
    views: [spanOf(running("busy", 1), "busy-0", 2_000_000n), spanOf(running("idle", 2), "idle-1", 9000n)],
  },
  {
    name: "a span last seen running",
    views: [spanOf(lastSeen("busy", 1), "busy-0", 9_000_000n), spanOf(lastSeen("idle", 2), "idle-1", 7000n)],
  },
  {
    name: "a waterfall span last seen running",
    views: [waterfallSpanOf(lastSeen("busy", 1), "busy-0"), waterfallSpanOf(lastSeen("idle", 2), "idle-1", 9000n)],
  },
  {
    name: "an operation with spans last seen running",
    views: [firstOperation(lastSeen("busy", 1)), firstOperation(lastSeen("idle", 3))],
  },
  {
    name: "the flame root with spans last seen running",
    views: [flameOf(lastSeen("busy", 1), everyTrace, []), flameOf(lastSeen("idle", 3), everyTrace, [])],
  },
  { name: "an external span", views: [spanOf(external("remote"), "remote"), spanOf(external("away"), "away")] },
  { name: "no span", views: [SpanDetails.noSpanDetails, SpanDetails.noSpanDetails] },
  {
    name: "a waterfall span with its timing",
    views: [
      waterfallSpanOf(ended("step", [10, 10, 100]), "step-0"),
      waterfallSpanOf(running("idle", 2), "idle-1", 9000n),
    ],
  },
  {
    name: "a flame path of overlapping calls",
    views: [
      flameOf(nested({ name: "checkout", child: "pay", overlapping: true }), everyTrace, ["checkout"]),
      flameOf(nested({ name: "render", child: "fetch", overlapping: true, millis: 13 }), everyTrace, ["render"]),
    ],
  },
  {
    name: "a flame path of calls in turn",
    views: [
      flameOf(nested({ name: "checkout", child: "pay", overlapping: false }), everyTrace, ["checkout"]),
      flameOf(nested({ name: "render", child: "fetch", overlapping: false, millis: 13 }), everyTrace, [
        "render",
        "fetch",
      ]),
    ],
  },
  {
    name: "the flame root of every trace",
    views: [
      flameOf(nested({ name: "checkout", child: "pay", overlapping: true }), everyTrace, []),
      flameOf(running("idle", 3), everyTrace, []),
    ],
  },
  {
    name: "a flame path whose children are partly running",
    views: [
      flameOf(halfRunning({ name: "checkout", child: "pay", millis: 10 }), everyTrace, ["checkout"]),
      flameOf(halfRunning({ name: "render", child: "fetch", millis: 13 }), everyTrace, ["render"]),
    ],
  },
  {
    name: "a counter and a gauge metric",
    views: [
      metricOf(MetricsApp.counter("http.requests", 3, { route: "/a" })),
      metricOf(MetricsApp.gauge("pool.size", 9)),
    ],
  },
  {
    name: "a histogram metric",
    views: [
      metricOf(MetricsApp.observedHistogram("latency", [[10, 2]], { count: 3, sum: 40 }, { unit: "ms" })),
      metricOf(
        MetricsApp.observedHistogram(
          "db.time",
          [
            [5, 1],
            [50, 7],
          ],
          { count: 9, sum: 120 },
        ),
      ),
    ],
  },
  {
    name: "a summary metric",
    views: [
      metricOf(
        MetricsApp.summary(
          "query",
          [
            [0.5, 3],
            [0.99, 9],
          ],
          { count: 4, sum: 20 },
        ),
      ),
      metricOf(MetricsApp.summary("render", [[0.9, undefined]])),
    ],
  },
  {
    name: "a frequency metric",
    views: [
      metricOf(MetricsApp.frequency("status", { "200": 3 })),
      metricOf(MetricsApp.frequency("route", { "/a": 1, "/b": 2 })),
    ],
  },
  { name: "no metric", views: [noMetricDetails, noMetricDetails] },
  {
    name: "a flame path within one trace",
    views: [
      flameOf(
        nested({ name: "checkout", child: "pay", overlapping: true }),
        TraceScope.cases.Trace.make({ rootId: "checkout" }),
        ["pay"],
      ),
      flameOf(
        nested({ name: "render", child: "fetch", overlapping: false }),
        TraceScope.cases.Trace.make({ rootId: "render" }),
        [],
      ),
    ],
  },
]

const proseOf = (view: Details.DetailsView) =>
  Function.pipe(
    view.full,
    Array.filter(Predicate.or(Details.DetailLine.$is("Text"), Details.DetailLine.$is("Heading"))),
    Array.map((line) => line.text),
  )

const staticLines = (shown: Case) => {
  const [first, second] = shown.views

  return Function.pipe(proseOf(first), Array.intersection(proseOf(second)), Array.dedupe)
}

const allCases = [...cases, ...debugCases]

describe("the static prose of the tracer, operations, heatmap, waterfall, flame, metric and debug details", () => {
  test("every case has prose that stays the same when its data changes", () => {
    expect(
      Function.pipe(
        allCases,
        Array.filter((shown) => staticLines(shown).length === 0),
        Array.map((shown) => shown.name),
      ),
    ).toEqual([])
  })

  test("every static line fits the narrowest details pane beside the data, so no part of it is cut", () => {
    const tooWide = Array.flatMap(allCases, (shown) =>
      Function.pipe(
        staticLines(shown),
        Array.filter((line) => cellWidth(displayText(line)) > narrowestBesideColumns),
        Array.map((line) => `${shown.name}: ${line}`),
      ),
    )

    expect(tooWide).toEqual([])
  })

  test("every debug fact label shows whole in the narrowest details pane beside the data", () => {
    const labelRoom = Details.mostFactLabelCells(narrowestBesideColumns) - 2

    const cutLabels = Function.pipe(
      debugCases,
      Array.flatMap((shown) => shown.views),
      Array.flatMap((view) => view.full),
      Array.filter(Details.DetailLine.$is("Fact")),
      Array.map((line) => line.label),
      Array.filter((label) => cellWidth(label) > labelRoom),
      Array.dedupe,
    )

    expect(cutLabels).toEqual([])
  })
})

const isSoundFact = (value: string, shown: ReturnType<typeof Details.fittedFact>, columns: number) => {
  const kept = shown.value.replace(/ ?…$/u, "")
  const whole = shown.value === value
  const atBoundary = value.startsWith(kept) && (kept === "" || /^[\s·]/u.test(value.slice(kept.length)))

  return cellWidth(`${shown.label}${shown.value}`) <= columns && (whole || atBoundary)
}

describe("a dynamic details fact", () => {
  const traceId = "a3ce929d0e0e47364bf92f3577b34da6"

  test("keeps the shared label column while its value fits, and takes its own label's room when not", () => {
    const shown: ReadonlyArray<{ readonly label: string; readonly value: string }> = [
      Details.fittedFact({ label: "span", value: "4bf92f3577b34da6" }, { labelWidth: 13, columns: 39 }),
      Details.fittedFact({ label: "trace", value: traceId }, { labelWidth: 13, columns: 39 }),
      Details.fittedFact({ label: "trace", value: `${traceId} · ${traceId}` }, { labelWidth: 13, columns: 41 }),
      Details.fittedFact({ label: "trace", value: `${traceId} · ${traceId}` }, { labelWidth: 13, columns: 39 }),
    ]

    expect(shown).toEqual([
      { label: "span         ", value: "4bf92f3577b34da6" },
      { label: "trace  ", value: traceId },
      { label: "trace  ", value: `${traceId} …` },
      { label: "trace  ", value: "…" },
    ])
  })

  test("never shows a value cut inside a token at any width, and never runs past its line", () => {
    const factPairs = [
      ["trace", traceId],
      ["effect.logLevel", "INFO"],
      ["http.url", "https://pay.example.test/v1/charges?amount=1250&currency=EUR"],
      ["Location", "/home/someone/projects/shop/src/payment/authorize.ts:84:12"],
      ["count", "1,234 ended · 12 failed · 3 running · 2 last seen running"],
    ] as const

    const broken = Array.flatMap(factPairs, ([label, value]) =>
      Function.pipe(
        Array.range(8, 80),
        Array.map((columns) => ({
          columns,
          shown: Details.fittedFact({ label, value }, { labelWidth: Details.mostFactLabelCells(columns), columns }),
        })),
        Array.filter((fitted) => !isSoundFact(value, fitted.shown, fitted.columns)),
        Array.map((fitted) => `${label} at ${fitted.columns}: ${jsonLiteral(fitted.shown)}`),
      ),
    )

    expect(broken).toEqual([])
  })
})
