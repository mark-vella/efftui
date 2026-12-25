import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as String from "effect/String"

import * as DurationBuckets from "./DurationBuckets.ts"
import * as OperationStats from "./OperationStats.ts"
import * as SpanTree from "./SpanTree.ts"
import * as Fixtures from "./fixtures.ts"

const treeOf = (messages: ReadonlyArray<SpanTree.Telemetry>) =>
  Array.reduce(messages, SpanTree.empty, Fixtures.ingestReported)

const childOf = (parentId: string, name: string) => Fixtures.someParent(Fixtures.spanJson({ spanId: parentId, name }))

const estimate = DurationBuckets.QuantileEstimate.$match({
  AtMost: (atMost) => `AtMost ${Math.round(atMost.nanos)}`,
  Longest: (longest) => `Longest ${Math.round(longest.nanos)}`,
  Above: (above) => `Above ${Math.round(above.nanos)}`,
})

const figures = (operation: OperationStats.Operation) => ({
  name: operation.name,
  count: operation.count,
  running: operation.running,
  failed: operation.failed,
  errorRate: Option.getOrNull(OperationStats.errorRate(operation)),
  latency: operation.latency.pipe(
    Option.map((latency) => ({
      ended: latency.ended,
      min: latency.min,
      max: latency.max,
      total: latency.total,
      self: latency.self,
      p50: estimate(latency.p50),
      p95: estimate(latency.p95),
      p99: estimate(latency.p99),
    })),
    Option.getOrNull,
  ),
})

const byName = Order.mapInput(String.Order, (operation: OperationStats.Operation) => operation.name)

const figuresOf = (tree: SpanTree.SpanTree) => {
  const inNameOrder = Array.sort(OperationStats.operations(tree), byName)

  return Array.map(inNameOrder, figures)
}

const request = [
  Fixtures.span({ spanId: "request", name: "request", status: Fixtures.succeededBetween("0", "10000000") }),
  Fixtures.span({
    spanId: "query-a",
    name: "db.query",
    status: Fixtures.succeededBetween("1000000", "4000000"),
    parent: childOf("request", "request"),
  }),
  Fixtures.span({
    spanId: "query-b",
    name: "db.query",
    status: Fixtures.failedBetween("2000000", "6000000", "timeout"),
    parent: childOf("request", "request"),
  }),
  Fixtures.span({
    spanId: "query-c",
    name: "db.query",
    status: Fixtures.startedAt("8000000"),
    parent: childOf("request", "request"),
  }),
  Fixtures.span({
    spanId: "render",
    name: "render",
    status: Fixtures.startedAt("7000000"),
    parent: childOf("request", "request"),
  }),
]

const retries = [
  Fixtures.span({ spanId: "outer", name: "retry", status: Fixtures.succeededBetween("20000000", "30000000") }),
  Fixtures.span({
    spanId: "inner",
    name: "retry",
    status: Fixtures.succeededBetween("21000000", "25000000"),
    parent: childOf("outer", "retry"),
  }),
]

describe("OperationStats.operations", () => {
  test("each span name sums its spans: running ones count but stay out of the latencies, and failures set the error rate", () => {
    expect(figuresOf(treeOf(request))).toEqual([
      {
        name: "db.query",
        count: 3,
        running: 1,
        failed: 1,
        errorRate: 0.5,
        latency: {
          ended: 2,
          min: 3_000_000,
          max: 4_000_000,
          total: 7_000_000,
          self: 7_000_000,
          p50: "AtMost 3162278",
          p95: "Longest 4000000",
          p99: "Longest 4000000",
        },
      },
      { name: "render", count: 1, running: 1, failed: 0, errorRate: null, latency: null },
      {
        name: "request",
        count: 1,
        running: 0,
        failed: 0,
        errorRate: 0,
        latency: {
          ended: 1,
          min: 10_000_000,
          max: 10_000_000,
          total: 10_000_000,
          self: 2_000_000,
          p50: "Longest 10000000",
          p95: "Longest 10000000",
          p99: "Longest 10000000",
        },
      },
    ])
  })

  test("a span nested in one of the same name adds to self but not again to total", () => {
    expect(figuresOf(treeOf(retries))).toEqual([
      {
        name: "retry",
        count: 2,
        running: 0,
        failed: 0,
        errorRate: 0,
        latency: {
          ended: 2,
          min: 4_000_000,
          max: 10_000_000,
          total: 10_000_000,
          self: 10_000_000,
          p50: "AtMost 4216965",
          p95: "Longest 10000000",
          p99: "Longest 10000000",
        },
      },
    ])
  })

  test("a span's self time leaves out the part of a child that runs past its end", () => {
    const tree = treeOf([
      Fixtures.span({ spanId: "handler", name: "handler", status: Fixtures.succeededBetween("0", "4000") }),
      Fixtures.span({
        spanId: "forked",
        name: "forked",
        status: Fixtures.succeededBetween("3000", "9000"),
        parent: childOf("handler", "handler"),
      }),
    ])

    expect(Array.map(figuresOf(tree), (operation) => [operation.name, operation.latency?.self])).toEqual([
      ["forked", 6000],
      ["handler", 3000],
    ])
  })

  test("the same tree gives the same operations", () => {
    const tree = treeOf(request)

    expect(OperationStats.operations(tree)).toBe(OperationStats.operations(tree))
  })
})

const leafUnder = (parentId: string, index: number) =>
  Fixtures.span({
    spanId: `${parentId}-leaf-${index}`,
    name: "leaf",
    status: Fixtures.succeededBetween(`${index * 1000}`, `${index * 1000 + 500}`),
    parent: childOf(parentId, "child"),
  })

const wideTrace = [
  Fixtures.span({ spanId: "root", name: "root", status: Fixtures.startedAt("0") }),
  ...Array.makeBy(10, (child) =>
    Fixtures.span({
      spanId: `child-${child}`,
      name: "child",
      status: Fixtures.startedAt("0"),
      parent: childOf("root", "root"),
    }),
  ),
  ...Array.flatMap(
    Array.makeBy(10, (child) => `child-${child}`),
    (parentId) => Array.makeBy(100, (index) => leafUnder(parentId, index)),
  ),
]

describe("OperationStats.subtreeStats", () => {
  test("a span added under one child renews that child's stats and keeps every other child's", () => {
    const before = treeOf(wideTrace)
    const untouched = Option.getOrThrow(SpanTree.find(before, "child-7"))
    const untouchedStats = OperationStats.subtreeStats(before, untouched)
    const rootStats = OperationStats.subtreeStats(before, Option.getOrThrow(SpanTree.find(before, "root")))

    OperationStats.operations(before)

    const after = Fixtures.ingestReported(before, leafUnder("child-3", 100))
    const maybeLeavesAfter = Array.findFirst(OperationStats.operations(after), (operation) => operation.name === "leaf")

    expect({
      leaves: Option.map(maybeLeavesAfter, (operation) => operation.count),
      untouchedKept:
        OperationStats.subtreeStats(after, Option.getOrThrow(SpanTree.find(after, "child-7"))) === untouchedStats,
      rootRenewed: OperationStats.subtreeStats(after, Option.getOrThrow(SpanTree.find(after, "root"))) !== rootStats,
      rootLeavesBefore: rootStats.get("leaf")?.count,
    }).toEqual({ leaves: Option.some(1001), untouchedKept: true, rootRenewed: true, rootLeavesBefore: 1000 })
  })
})
