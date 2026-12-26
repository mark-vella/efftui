import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Option from "effect/Option"

import { Comparison, sameNameComparison } from "./Comparison.ts"
import * as SpanTree from "./SpanTree.ts"
import { ingestReported, someParent, span, spanJson, startedAt, succeededBetween } from "./fixtures.ts"

const treeOf = (messages: ReadonlyArray<SpanTree.Telemetry>) => Array.reduce(messages, SpanTree.empty, ingestReported)

const lasting = (spanId: string, nanos: number, traceId = "trace-1") =>
  span({ spanId, traceId, name: "db.query", status: succeededBetween("0", `${nanos}`) })

type Counts = {
  readonly others: number
  readonly faster: number
  readonly tied: number
  readonly slower: number
  readonly ended: number
}

const counts = (comparison: Option.Option<Comparison>) =>
  Option.map(comparison, (found): Counts | "not ended" =>
    Comparison.$match(found, {
      NotEnded: () => "not ended" as const,
      Compared: ({ others, faster, tied, slower, latency }) => ({ others, faster, tied, slower, ended: latency.ended }),
    }),
  )

describe("Comparison.sameNameComparison", () => {
  test("ties count apart from faster and slower, and only the selected span itself is left out", () => {
    const tree = treeOf([
      lasting("a", 1000, "trace-1"),
      lasting("b", 3000, "trace-2"),
      lasting("selected", 3000, "trace-3"),
      lasting("c", 3000, "trace-4"),
      lasting("d", 9000, "trace-5"),
      span({ spanId: "running", traceId: "trace-6", name: "db.query", status: startedAt("0") }),
      span({ spanId: "other", traceId: "trace-7", name: "render", status: succeededBetween("0", "3000") }),
    ])

    expect(counts(sameNameComparison(tree, "selected"))).toEqual(
      Option.some({ others: 4, faster: 1, tied: 2, slower: 1, ended: 5 }),
    )
  })

  test("same-name spans in other traces and nested under other spans are compared", () => {
    const tree = treeOf([
      span({ spanId: "root", name: "request", status: succeededBetween("0", "20000") }),
      span({
        spanId: "nested",
        name: "db.query",
        status: succeededBetween("0", "5000"),
        parent: someParent(spanJson({ spanId: "root", name: "request" })),
      }),
      lasting("selected", 2000, "trace-2"),
    ])

    expect(counts(sameNameComparison(tree, "selected"))).toEqual(
      Option.some({ others: 1, faster: 0, tied: 0, slower: 1, ended: 2 }),
    )
  })

  test("a running span has no comparison yet, and a span the tree no longer holds has none at all", () => {
    const tree = treeOf([lasting("a", 1000), span({ spanId: "running", name: "db.query", status: startedAt("0") })])

    expect(counts(sameNameComparison(tree, "running"))).toEqual(Option.some<Counts | "not ended">("not ended"))
    expect(sameNameComparison(tree, "gone")).toEqual(Option.none())
  })
})
