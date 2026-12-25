import { describe, expect, test } from "bun:test"
import * as Arbitrary from "effect/Arbitrary"
import * as Array from "effect/Array"
import * as BigInt from "effect/BigInt"
import * as Effect from "effect/Effect"
import * as HashSet from "effect/HashSet"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { it } from "@efftui/testing/effect-test.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { TraceScope } from "@efftui/tracer/TraceScope.ts"
import * as ViewWindow from "@efftui/tracer/ViewWindow.ts"
import * as Bars from "@efftui/tracer/bars.ts"
import { cells } from "@efftui/tracer/bars.ts"
import {
  externalSpanJson,
  failedBetween,
  someParent,
  span,
  spanJson,
  startedAt,
  succeededBetween,
  ingestReported,
} from "@efftui/tracer/fixtures.ts"

import * as TimelineLayout from "./TimelineLayout.ts"

const build = (messages: ReadonlyArray<SpanTree.Telemetry>) => Array.reduce(messages, SpanTree.empty, ingestReported)

const underRoot = someParent(spanJson({ spanId: "root", name: "root", status: startedAt("1000") }))

const trace = build([
  span({ spanId: "fetch", name: "fetch", status: succeededBetween("1155", "1530"), parent: underRoot }),
  span({ spanId: "parse", name: "parse", status: failedBetween("1500", "1600", "boom"), parent: underRoot }),
  span({ spanId: "poll", name: "poll", status: startedAt("1700"), parent: underRoot }),
  span({ spanId: "root", name: "root", status: succeededBetween("1000", "2000") }),
])

const windowOf = (start: bigint, end: bigint) => Option.getOrThrow(ViewWindow.make({ start, end }))

const wholeTrace = windowOf(1000n, 2000n)

const allTraces = TraceScope.cases.AllTraces.make({})

const traceOf = (rootId: string) => TraceScope.cases.Trace.make({ rootId })

const view: TimelineLayout.TimelineView = {
  tree: trace,
  scope: allTraces,
  expanded: HashSet.make("root"),
  selected: Option.some("fetch"),
  bounds: wholeTrace,
  window: wholeTrace,
  width: cells(10),
  now: 1900n,
}

const everyRow: TimelineLayout.RowRange = { start: 0, count: 100 }

const rowsOf = (shown: TimelineLayout.TimelineView) => TimelineLayout.rows(shown, everyRow)

const at = (cell: number, eighths: number): Bars.CellOffset => ({ cell, eighths })

const barsOf = (rows: ReadonlyArray<TimelineLayout.TimelineRow>) =>
  Array.map(rows, ({ spanId, bar }) => [spanId, Option.getOrNull(bar)])

const pollBar = (now: bigint) => Array.findFirst(barsOf(rowsOf({ ...view, now })), ([spanId]) => spanId === "poll")

describe("TimelineLayout.rows", () => {
  test("bars land on literal cells and eighths for a known window and width", () => {
    expect(rowsOf(view)).toEqual([
      {
        spanId: "root",
        depth: 0,
        label: "root",
        hasChildren: true,
        isExpanded: true,
        isSelected: false,
        status: SpanTree.find(trace, "root").pipe(Option.getOrThrow, SpanTree.status),
        tone: "succeeded",
        bar: Option.some({ start: at(0, 0), end: at(10, 0) }),
      },
      {
        spanId: "fetch",
        depth: 1,
        label: "fetch",
        hasChildren: false,
        isExpanded: false,
        isSelected: true,
        status: SpanTree.find(trace, "fetch").pipe(Option.getOrThrow, SpanTree.status),
        tone: "succeeded",
        bar: Option.some({ start: at(1, 4), end: at(5, 3) }),
      },
      {
        spanId: "parse",
        depth: 1,
        label: "parse",
        hasChildren: false,
        isExpanded: false,
        isSelected: false,
        status: SpanTree.find(trace, "parse").pipe(Option.getOrThrow, SpanTree.status),
        tone: "failed",
        bar: Option.some({ start: at(5, 0), end: at(6, 0) }),
      },
      {
        spanId: "poll",
        depth: 1,
        label: "poll",
        hasChildren: false,
        isExpanded: false,
        isSelected: false,
        status: SpanTree.find(trace, "poll").pipe(Option.getOrThrow, SpanTree.status),
        tone: "running",
        bar: Option.some({ start: at(7, 0), end: at(9, 0) }),
      },
    ])
  })

  test("a row range holds only its rows, each measured in the view's window", () => {
    expect(barsOf(TimelineLayout.rows(view, { start: 1, count: 2 }))).toEqual([
      ["fetch", { start: at(1, 4), end: at(5, 3) }],
      ["parse", { start: at(5, 0), end: at(6, 0) }],
    ])
    expect(TimelineLayout.rows(view, { start: 4, count: 3 })).toEqual([])
  })

  test("a collapsed span hides its children", () => {
    expect(Array.map(rowsOf({ ...view, expanded: HashSet.empty() }), (row) => row.spanId)).toEqual(["root"])
  })

  test("a zoomed window clips bars at its edges and drops spans outside it", () => {
    expect(barsOf(rowsOf({ ...view, window: windowOf(1400n, 1600n) }))).toEqual([
      ["root", { start: at(0, 0), end: at(10, 0) }],
      ["fetch", { start: at(0, 0), end: at(6, 4) }],
      ["parse", { start: at(5, 0), end: at(10, 0) }],
      ["poll", null],
    ])
  })

  test("a span that only touches the window's start or exclusive end is not drawn", () => {
    const tree = build([
      span({ spanId: "early", name: "early", status: succeededBetween("1000", "2000") }),
      span({ spanId: "late", name: "late", status: succeededBetween("2000", "3000") }),
    ])

    const barsIn = (window: ViewWindow.TimeWindow) =>
      barsOf(rowsOf({ ...view, tree, bounds: windowOf(1000n, 3000n), window }))

    expect(barsIn(windowOf(1000n, 2000n))).toEqual([
      ["early", { start: at(0, 0), end: at(10, 0) }],
      ["late", null],
    ])
    expect(barsIn(windowOf(2000n, 3000n))).toEqual([
      ["early", null],
      ["late", { start: at(0, 0), end: at(10, 0) }],
    ])
  })

  test("a running span extends to now", () => {
    expect(pollBar(1800n)).toEqual(Option.some(["poll", { start: at(7, 0), end: at(8, 0) }]))
    expect(pollBar(1900n)).toEqual(Option.some(["poll", { start: at(7, 0), end: at(9, 0) }]))
  })

  test("an external span stretches across the whole trace", () => {
    const tree = build([
      span({
        spanId: "local",
        name: "local",
        status: succeededBetween("1200", "1300"),
        parent: someParent(externalSpanJson("remote")),
      }),
    ])

    const rows = rowsOf({
      ...view,
      tree,
      expanded: HashSet.make("remote"),
      bounds: windowOf(1200n, 1300n),
      window: windowOf(1200n, 1300n),
      width: cells(4),
    })

    expect(Array.map(rows, ({ label, tone, bar }) => [label, tone, Option.getOrNull(bar)])).toEqual([
      ["External Span", "external", { start: at(0, 0), end: at(4, 0) }],
      ["local", "succeeded", { start: at(0, 0), end: at(4, 0) }],
    ])
  })
})

describe("TimelineLayout traces and scope", () => {
  const twoTraces = build([
    span({ spanId: "a", name: "first", status: succeededBetween("1000", "2000") }),
    span({
      spanId: "a1",
      name: "first child",
      status: succeededBetween("1100", "1200"),
      parent: someParent(spanJson({ spanId: "a", name: "first" })),
    }),
    span({ spanId: "b", name: "second", status: startedAt("3000") }),
  ])

  const labels = (scope: TraceScope) =>
    Array.map(rowsOf({ ...view, tree: twoTraces, scope, expanded: HashSet.make("a", "b") }), (row) => row.label)

  test("a selected trace shows only its own spans; all traces share one axis", () => {
    expect(labels(traceOf("a"))).toEqual(["first", "first child"])
    expect(labels(allTraces)).toEqual(["first", "first child", "second"])
    expect(labels(traceOf("a1"))).toEqual([])
  })

  test("trace bounds run from the earliest start to the latest end, with running spans ending at now", () => {
    expect(TimelineLayout.traceBounds(twoTraces, allTraces, 3500n)).toEqual(Option.some(windowOf(1000n, 3500n)))
    expect(TimelineLayout.traceBounds(twoTraces, traceOf("a"), 3500n)).toEqual(Option.some(windowOf(1000n, 2000n)))
    expect(TimelineLayout.traceBounds(SpanTree.empty, allTraces, 3500n)).toEqual(Option.none())
  })

  test("bounds follow each new tree, and a scope runs while any span in it runs", () => {
    const withLaterTrace = ingestReported(
      twoTraces,
      span({ spanId: "c", name: "third", status: succeededBetween("3200", "4000") }),
    )

    expect(TimelineLayout.traceBounds(twoTraces, allTraces, 3500n)).toEqual(Option.some(windowOf(1000n, 3500n)))
    expect(TimelineLayout.traceBounds(withLaterTrace, allTraces, 3500n)).toEqual(Option.some(windowOf(1000n, 4000n)))
    expect(TimelineLayout.traceBounds(withLaterTrace, allTraces, 4800n)).toEqual(Option.some(windowOf(1000n, 4800n)))
    expect(
      [allTraces, traceOf("a"), traceOf("b")].map((scope) => TimelineLayout.isRunning(withLaterTrace, scope)),
    ).toEqual([true, false, true])
  })

  test("a span arriving under a child already laid out moves the bounds and joins the rows of the new tree only", () => {
    const expanded = HashSet.make("a", "a1")
    const treeLabels = (tree: SpanTree.SpanTree) => Array.map(rowsOf({ ...view, tree, expanded }), (row) => row.label)

    const before = [TimelineLayout.traceBounds(twoTraces, allTraces, 3500n), treeLabels(twoTraces)]

    const deeper = ingestReported(
      twoTraces,
      span({
        spanId: "a1x",
        name: "grandchild",
        status: succeededBetween("900", "950"),
        parent: someParent(
          spanJson({ spanId: "a1", name: "first child", parent: someParent(spanJson({ spanId: "a", name: "first" })) }),
        ),
      }),
    )

    expect(before).toEqual([Option.some(windowOf(1000n, 3500n)), ["first", "first child", "second"]])
    expect(TimelineLayout.traceBounds(deeper, allTraces, 3500n)).toEqual(Option.some(windowOf(900n, 3500n)))
    expect(treeLabels(deeper)).toEqual(["first", "first child", "grandchild", "second"])
    expect(treeLabels(twoTraces)).toEqual(["first", "first child", "second"])
  })

  test("a lone zero-length span bounds a one-nanosecond trace", () => {
    const instant = build([span({ spanId: "now", name: "now", status: succeededBetween("1500", "1500") })])

    expect(TimelineLayout.traceBounds(instant, allTraces, 1900n)).toEqual(Option.some(windowOf(1500n, 1501n)))
  })
})

const paintedWidth = (bar: Bars.Bar, width: Bars.Cells) =>
  Array.reduce(Bars.paint(bar, width), 0, (total, run) => total + run.text.length)

const viewOver = (
  tree: SpanTree.SpanTree,
  window: ViewWindow.TimeWindow,
  width: number,
): TimelineLayout.TimelineView => ({
  ...view,
  tree,
  expanded: HashSet.make("root"),
  selected: Option.none(),
  bounds: window,
  window,
  width: cells(width),
})

const staysWithin = ([length, width, childPermille]: [bigint, number, number]) => {
  const start = 1_790_000_000_000_000_000n
  const end = start + length
  const childStart = start + (length * BigInt.BigInt(childPermille)) / 1000n

  const longView = viewOver(
    build([
      span({
        spanId: "child",
        name: "child",
        status: succeededBetween(`${childStart}`, `${end}`),
        parent: someParent(spanJson({ spanId: "root", name: "root", status: startedAt(`${start}`) })),
      }),
      span({ spanId: "root", name: "root", status: succeededBetween(`${start}`, `${end}`) }),
    ]),
    windowOf(start, end),
    width,
  )

  const bars = Array.getSomes(Array.map(rowsOf(longView), (row) => row.bar))

  return bars.length === 2 && Array.every(bars, (bar) => paintedWidth(bar, cells(width)) === width)
}

describe("TimelineLayout long windows", () => {
  test("a span reaching the end of a thirteen-hour window ends on the last of 201 cells", () => {
    const end = 1000n + 46_800_000_000_003n

    const longView = viewOver(
      build([span({ spanId: "root", name: "root", status: succeededBetween("1000", `${end}`) })]),
      windowOf(1000n, end),
      201,
    )

    expect(barsOf(rowsOf(longView))).toEqual([["root", { start: at(0, 0), end: at(201, 0) }]])
    expect(paintedWidth({ start: at(0, 0), end: at(201, 0) }, cells(201))).toBe(201)
  })

  it.effect("bars stay within the width for any window from 90 minutes to 12 days", () =>
    Effect.gen(function* () {
      const longWindows = Arbitrary.all([
        Arbitrary.schema(
          Schema.BigInt.check(Schema.isBetweenBigInt({ minimum: 5_400_000_000_000n, maximum: 1_036_800_000_000_000n })),
        ),
        Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 400 }))),
        Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 999 }))),
      ])

      const result = yield* Arbitrary.checkEffect(longWindows, staysWithin, { runs: 500 })

      expect(Arbitrary.formatCheckFailure(result)).toBeUndefined()
    }),
  )
})

describe("TimelineLayout cell widths", () => {
  test("a fractional pane width lays out like its whole cells", () => {
    expect(rowsOf({ ...view, width: cells(10.3) })).toEqual(rowsOf(view))
  })

  test("no width draws no bars", () => {
    expect(Array.map(rowsOf({ ...view, width: cells(0) }), (row) => row.bar)).toEqual([
      Option.none(),
      Option.none(),
      Option.none(),
      Option.none(),
    ])
  })
})
