import { expect, test } from "bun:test"
import * as Array from "effect/Array"

import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { TraceScope } from "@efftui/tracer/TraceScope.ts"
import * as Fixtures from "@efftui/tracer/fixtures.ts"
import * as Details from "@efftui/ui/details.ts"

import { flameGraph } from "./FlameGraph.ts"
import { flameDetails } from "./details.ts"

const ms = (millis: number) => `${millis * 1_000_000}`

const under = (spanId: string, name: string) => Fixtures.someParent(Fixtures.spanJson({ spanId, name }))

const mixed = Array.reduce(
  [
    Fixtures.span({ spanId: "a", traceId: "a", name: "checkout", status: Fixtures.succeededBetween(ms(0), ms(100)) }),
    Fixtures.span({
      spanId: "a-pay-1",
      traceId: "a",
      name: "pay",
      status: Fixtures.failedBetween(ms(10), ms(60), "declined"),
      parent: under("a", "checkout"),
    }),
    Fixtures.span({
      spanId: "a-pay-2",
      traceId: "a",
      name: "pay",
      status: Fixtures.succeededBetween(ms(20), ms(90)),
      parent: under("a", "checkout"),
    }),
    Fixtures.span({
      spanId: "a-audit",
      traceId: "a",
      name: "audit",
      status: Fixtures.startedAt(ms(30)),
      parent: under("a", "checkout"),
    }),
    Fixtures.span({
      spanId: "b",
      traceId: "b",
      name: "checkout",
      status: Fixtures.failedBetween(ms(200), ms(260), "timeout"),
    }),
    Fixtures.span({
      spanId: "b-pay",
      traceId: "b",
      name: "pay",
      status: Fixtures.succeededBetween(ms(210), ms(250)),
      parent: under("b", "checkout"),
    }),
    Fixtures.span({
      spanId: "handler",
      traceId: "c",
      name: "handler",
      status: Fixtures.succeededBetween(ms(300), ms(320)),
      parent: Fixtures.someParent(Fixtures.externalSpanJson("remote")),
    }),
  ],
  SpanTree.empty,
  Fixtures.ingestReported,
)

const now = BigInt(ms(95))

const allTraces = TraceScope.cases.AllTraces.make({})

const lineText = Details.DetailLine.$match({
  Title: (title) => title.text,
  Heading: (heading) => heading.text,
  Text: (line) => line.text,
  Fact: (fact) => `${fact.label}: ${fact.value}`,
  Hint: (hint) => hint.text,
  Blank: () => "",
})

const compact = (text: string) => text.replaceAll(/(\S) {2,}/g, "$1  ").trimEnd()

const shown = (path: ReadonlyArray<string>, columns = 78) =>
  Array.map(flameDetails(mixed, allTraces, flameGraph(mixed, allTraces, now).root, path, columns).full, (line) =>
    compact(lineText(line)),
  )

test("the root counts traces, sums its children's failures and running calls, and averages only ended calls", () => {
  expect(Array.take(shown([]), 3)).toEqual([
    "all traces",
    "3 traces · 1 failed · 0 running · 1 external · total 180ms",
    "self 0ns · mean of 2 ended 80.0ms",
  ])
})

test("a path of overlapping calls splits into its children and the time none covers, without a printed sum", () => {
  expect(shown(["checkout"])).toEqual([
    "checkout",
    "2 calls · 1 failed · 0 running · total 160ms",
    "self 35.0ms · average 80.0ms · 88.9% of parent",
    "aggregated by span-name path",
    "over 3 traces",
    "no one trace ID or attribute set",
    "",
    "Inside this path  Calls  Total  Average Failed Running",
    "pay  3  160ms  53.3ms  1  0",
    "audit  1  65.0ms+  –  0  1",
    "(self) time not covered by a child  35.0ms",
    "average counts ended calls only",
    "child calls overlap in time",
  ])
})

test("a child whose calls are partly running averages its ended calls alone, and the table says so", () => {
  const halfRunning = Array.reduce(
    [
      Fixtures.span({
        spanId: "one",
        traceId: "one",
        name: "root",
        status: Fixtures.succeededBetween(ms(0), ms(100)),
      }),
      Fixtures.span({
        spanId: "one-child",
        traceId: "one",
        name: "child",
        status: Fixtures.succeededBetween(ms(10), ms(20)),
        parent: under("one", "root"),
      }),
      Fixtures.span({
        spanId: "two",
        traceId: "two",
        name: "root",
        status: Fixtures.succeededBetween(ms(200), ms(300)),
      }),
      Fixtures.span({
        spanId: "two-child",
        traceId: "two",
        name: "child",
        status: Fixtures.startedAt(ms(250)),
        parent: under("two", "root"),
      }),
    ],
    SpanTree.empty,
    Fixtures.ingestReported,
  )

  const lines = Array.map(
    flameDetails(halfRunning, allTraces, flameGraph(halfRunning, allTraces, BigInt(ms(300))).root, ["root"], 78).full,
    (line) => compact(lineText(line)),
  )

  expect(Array.drop(lines, 7)).toEqual([
    "Inside this path  Calls  Total  Average Failed Running",
    "child  2  60.0ms+  10.0ms  0  1",
    "(self) time not covered by a child  140ms",
    "average counts ended calls only",
  ])
})

test("a child of overlapping calls takes its share of the parent's child time, and a running path averages none", () => {
  expect([Array.take(shown(["checkout", "pay"]), 3), Array.take(shown(["checkout", "audit"]), 3)]).toEqual([
    [
      "checkout / pay",
      "3 calls · 1 failed · 0 running · total 160ms",
      "self 160ms · average 53.3ms · 71.1% of parent's child time",
    ],
    [
      "checkout / audit",
      "1 call · 0 failed · 1 running · total 65.0ms+",
      "self 65.0ms · none ended yet · 28.9% of parent's child time",
    ],
  ])
})

test("a span from another process counts as an external call that never ends", () => {
  expect(Array.take(shown(["External Span"]), 3)).toEqual([
    "External Span",
    "1 call · 0 failed · 0 running · 1 external · total 20.0ms",
    "self 0ns · none ended yet · 11.1% of parent",
  ])
})

test("a narrow details pane keeps the calls and total columns and drops the rest", () => {
  expect(Array.drop(shown(["checkout"], 34), 7)).toEqual([
    "Inside this path  Calls  Total",
    "pay  3  160ms",
    "audit  1  65.0ms+",
    "(self) time not…  35.0ms",
    "child calls overlap in time",
  ])
})
