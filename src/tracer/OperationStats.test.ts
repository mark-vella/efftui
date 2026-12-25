import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as String from "effect/String"

import * as DurationBuckets from "./DurationBuckets.ts"
import { errorRate, operations, subtreeStats } from "./OperationStats.ts"
import type { Operation } from "./OperationStats.ts"
import * as SpanTree from "./SpanTree.ts"
import { failedBetween, someParent, span, spanJson, startedAt, succeededBetween, ingestReported } from "./fixtures.ts"

const treeOf = (messages: ReadonlyArray<SpanTree.Telemetry>) => Array.reduce(messages, SpanTree.empty, ingestReported)

const childOf = (parentId: string, name: string) => someParent(spanJson({ spanId: parentId, name }))

const estimate = DurationBuckets.QuantileEstimate.$match({
  AtMost: ({ nanos }) => `AtMost ${Math.round(nanos)}`,
  Longest: ({ nanos }) => `Longest ${Math.round(nanos)}`,
  Above: ({ nanos }) => `Above ${Math.round(nanos)}`,
})

const figures = (operation: Operation) => ({
  name: operation.name,
  count: operation.count,
  running: operation.running,
  failed: operation.failed,
  errorRate: Option.getOrNull(errorRate(operation)),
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

const byName = Order.mapInput(String.Order, (operation: Operation) => operation.name)

const figuresOf = (tree: SpanTree.SpanTree) => Array.map(Array.sort(operations(tree), byName), figures)

const request = [
  span({ spanId: "request", name: "request", status: succeededBetween("0", "10000000") }),
  span({
    spanId: "query-a",
    name: "db.query",
    status: succeededBetween("1000000", "4000000"),
    parent: childOf("request", "request"),
  }),
  span({
    spanId: "query-b",
    name: "db.query",
    status: failedBetween("2000000", "6000000", "timeout"),
    parent: childOf("request", "request"),
  }),
  span({ spanId: "query-c", name: "db.query", status: startedAt("8000000"), parent: childOf("request", "request") }),
  span({ spanId: "render", name: "render", status: startedAt("7000000"), parent: childOf("request", "request") }),
]

const retries = [
  span({ spanId: "outer", name: "retry", status: succeededBetween("20000000", "30000000") }),
  span({
    spanId: "inner",
    name: "retry",
    status: succeededBetween("21000000", "25000000"),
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
      span({ spanId: "handler", name: "handler", status: succeededBetween("0", "4000") }),
      span({
        spanId: "forked",
        name: "forked",
        status: succeededBetween("3000", "9000"),
        parent: childOf("handler", "handler"),
      }),
    ])

    expect(Array.map(figuresOf(tree), ({ name, latency }) => [name, latency?.self])).toEqual([
      ["forked", 6000],
      ["handler", 3000],
    ])
  })

  test("the same tree gives the same operations", () => {
    const tree = treeOf(request)

    expect(operations(tree)).toBe(operations(tree))
  })
})

const leafUnder = (parentId: string, index: number) =>
  span({
    spanId: `${parentId}-leaf-${index}`,
    name: "leaf",
    status: succeededBetween(`${index * 1000}`, `${index * 1000 + 500}`),
    parent: childOf(parentId, "child"),
  })

const wideTrace = [
  span({ spanId: "root", name: "root", status: startedAt("0") }),
  ...Array.makeBy(10, (child) =>
    span({ spanId: `child-${child}`, name: "child", status: startedAt("0"), parent: childOf("root", "root") }),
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
    const untouchedStats = subtreeStats(before, untouched)
    const rootStats = subtreeStats(before, Option.getOrThrow(SpanTree.find(before, "root")))

    operations(before)

    const after = ingestReported(before, leafUnder("child-3", 100))
    const leavesAfter = Array.findFirst(operations(after), (operation) => operation.name === "leaf")

    expect({
      leaves: Option.map(leavesAfter, (operation) => operation.count),
      untouchedKept: subtreeStats(after, Option.getOrThrow(SpanTree.find(after, "child-7"))) === untouchedStats,
      rootRenewed: subtreeStats(after, Option.getOrThrow(SpanTree.find(after, "root"))) !== rootStats,
      rootLeavesBefore: rootStats.get("leaf")?.count,
    }).toEqual({ leaves: Option.some(1001), untouchedKept: true, rootRenewed: true, rootLeavesBefore: 1000 })
  })
})
