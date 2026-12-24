import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"

import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { TraceScope } from "@efftui/tracer/TraceScope.ts"
import {
  externalSpanJson,
  failedBetween,
  ingestReported,
  someParent,
  span,
  spanJson,
  spansBeyondAnyNumber,
  startedAt,
  succeededBetween,
} from "@efftui/tracer/fixtures.ts"

import { flameGraph, isConcurrent } from "./FlameGraph.ts"
import type { FlameNode } from "./FlameGraph.ts"

const treeOf = (messages: ReadonlyArray<SpanTree.Telemetry>) => Array.reduce(messages, SpanTree.empty, ingestReported)

const childOf = (parentId: string, name: string) => someParent(spanJson({ spanId: parentId, name }))

const allTraces = TraceScope.cases.AllTraces.make({})

const traceOf = (rootId: string) => TraceScope.cases.Trace.make({ rootId })

type Figures = {
  readonly name: string
  readonly total: number
  readonly self: number
  readonly count: number
  readonly failed: number
  readonly running: number
  readonly children: ReadonlyArray<Figures>
}

const millis = (nanos: number) => nanos / 1_000_000

const figures = (node: FlameNode): Figures => ({
  name: node.name,
  total: millis(node.total),
  self: millis(node.self),
  count: node.count,
  failed: node.failed,
  running: node.running,
  children: Array.map(node.children, figures),
})

const twoRequests = [
  span({ spanId: "first", name: "request", status: succeededBetween("0", "10000000") }),
  span({
    spanId: "first-query",
    name: "db.query",
    status: succeededBetween("1000000", "4000000"),
    parent: childOf("first", "request"),
  }),
  span({
    spanId: "first-render",
    name: "render",
    status: succeededBetween("5000000", "7000000"),
    parent: childOf("first", "request"),
  }),
  span({ spanId: "second", name: "request", status: succeededBetween("20000000", "26000000") }),
  span({
    spanId: "second-query",
    name: "db.query",
    status: failedBetween("21000000", "23000000", "timeout"),
    parent: childOf("second", "request"),
  }),
]

const fanOut = [
  span({ spanId: "fan", name: "fan-out", status: succeededBetween("0", "10000000") }),
  ...Array.map(
    [
      ["0", "8000000"],
      ["1000000", "9000000"],
      ["2000000", "10000000"],
    ] as const,
    ([start, end], index) =>
      span({
        spanId: `fetch-${index}`,
        name: "fetch",
        status: succeededBetween(start, end),
        parent: childOf("fan", "fan-out"),
      }),
  ),
]

const stillRunning = [
  span({ spanId: "job", name: "job", status: startedAt("0") }),
  span({ spanId: "step", name: "step", status: succeededBetween("0", "3000000"), parent: childOf("job", "job") }),
]

describe("FlameGraph.flameGraph", () => {
  test("two traces with the same root merge into one box per name path, summing total, self, count and failures", () => {
    expect(figures(flameGraph(treeOf(twoRequests), allTraces, 0n).root)).toEqual({
      name: "all traces",
      total: 16,
      self: 0,
      count: 2,
      failed: 0,
      running: 0,
      children: [
        {
          name: "request",
          total: 16,
          self: 9,
          count: 2,
          failed: 0,
          running: 0,
          children: [
            { name: "db.query", total: 5, self: 5, count: 2, failed: 1, running: 0, children: [] },
            { name: "render", total: 2, self: 2, count: 1, failed: 0, running: 0, children: [] },
          ],
        },
      ],
    })
  })

  test("children that overlap add up past their parent, whose self time is only what none of them covers", () => {
    const fan = figures(flameGraph(treeOf(fanOut), traceOf("fan"), 0n).root)

    expect([fan.total, fan.self, fan.children]).toEqual([
      10,
      0,
      [{ name: "fetch", total: 24, self: 24, count: 3, failed: 0, running: 0, children: [] }],
    ])
  })

  test("a box whose children ran at once for longer than it is concurrent, and one whose children ran in turn is not", () => {
    expect([
      isConcurrent(flameGraph(treeOf(fanOut), traceOf("fan"), 0n).root),
      isConcurrent(flameGraph(treeOf(twoRequests), traceOf("first"), 0n).root),
    ]).toEqual([true, false])
  })

  test("a running span runs until now, so the same tree measures it longer at a later now", () => {
    const tree = treeOf(stillRunning)
    const at = (now: bigint) => flameGraph(tree, traceOf("job"), now)
    const later = figures(at(20_000_000n).root)

    expect([
      [figures(at(10_000_000n).root), at(10_000_000n).settled],
      [later.total, later.self],
    ]).toEqual([
      [
        {
          name: "job",
          total: 10,
          self: 7,
          count: 1,
          failed: 0,
          running: 1,
          children: [{ name: "step", total: 3, self: 3, count: 1, failed: 0, running: 0, children: [] }],
        },
        false,
      ],
      [20, 17],
    ])
  })

  test("a span from another process lasts the time its children cover, counting an overlap once, with no self time", () => {
    const remoteFetches = [
      span({
        spanId: "fetch-a",
        name: "fetch",
        status: succeededBetween("0", "4000000"),
        parent: someParent(externalSpanJson("remote")),
      }),
      span({
        spanId: "fetch-b",
        name: "fetch",
        status: succeededBetween("2000000", "6000000"),
        parent: someParent(externalSpanJson("remote")),
      }),
    ]

    expect(figures(flameGraph(treeOf(remoteFetches), traceOf("remote"), 0n).root)).toEqual({
      name: "External Span",
      total: 6,
      self: 0,
      count: 1,
      failed: 0,
      running: 0,
      children: [{ name: "fetch", total: 8, self: 8, count: 2, failed: 0, running: 0, children: [] }],
    })
  })

  test("a span longer than a number holds exactly counts as the longest exact length, and one that ends before it starts as none", () => {
    const longest = 9_007_199_254_740_991

    expect(
      Array.map(
        flameGraph(treeOf(spansBeyondAnyNumber), allTraces, 0n).root.children,
        ({ name, total, self, count }) => ({
          name,
          total,
          self,
          count,
        }),
      ),
    ).toEqual([
      { name: "ancient", total: longest, self: longest, count: 1 },
      { name: "endless", total: longest, self: longest, count: 1 },
      { name: "skewed", total: longest, self: longest, count: 2 },
    ])
  })

  test("a graph with no running span is settled", () => {
    expect(flameGraph(treeOf(twoRequests), allTraces, 0n).settled).toBe(true)
  })

  test("one trace's graph has its root span at the top, and a trace the tree no longer holds shows every trace", () => {
    const tree = treeOf(twoRequests)

    expect([
      figures(flameGraph(tree, traceOf("second"), 0n).root),
      flameGraph(tree, traceOf("gone"), 0n).root.name,
    ]).toEqual([
      {
        name: "request",
        total: 6,
        self: 4,
        count: 1,
        failed: 0,
        running: 0,
        children: [{ name: "db.query", total: 2, self: 2, count: 1, failed: 1, running: 0, children: [] }],
      },
      "all traces",
    ])
  })

  test("a span added to one trace leaves the other trace's merged boxes as they were", () => {
    const before = treeOf(twoRequests)

    const after = ingestReported(
      before,
      span({
        spanId: "second-render",
        name: "render",
        status: succeededBetween("24000000", "25000000"),
        parent: childOf("second", "request"),
      }),
    )

    expect([
      flameGraph(after, traceOf("first"), 0n).root === flameGraph(before, traceOf("first"), 0n).root,
      figures(flameGraph(after, traceOf("second"), 0n).root).children.map(({ name }) => name),
    ]).toEqual([true, ["db.query", "render"]])
  })
})
