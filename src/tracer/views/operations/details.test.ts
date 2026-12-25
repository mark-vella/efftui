import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"

import { operations } from "@efftui/tracer/OperationStats.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { spanDetails } from "@efftui/tracer/details.ts"
import * as Fixtures from "@efftui/tracer/fixtures.ts"
import * as Details from "@efftui/ui/details.ts"

import { operationDetails } from "./details.ts"

const treeOf = (durations: ReadonlyArray<number>) =>
  Function.pipe(
    durations,
    Array.map((nanos, index) =>
      Fixtures.span({
        spanId: `step-${index}`,
        name: "step",
        status: Fixtures.succeededBetween("1000", `${1000 + nanos}`),
      }),
    ),
    Array.reduce(SpanTree.empty, Fixtures.ingestReported),
  )

const lineText = Details.DetailLine.$match({
  Title: (title) => title.text,
  Heading: (heading) => heading.text,
  Text: (line) => line.text,
  Fact: (fact) => `${fact.label} ${fact.value}`,
  Hint: (hint) => hint.text,
  Blank: () => "",
})

const claims = (durations: ReadonlyArray<number>) => {
  const tree = treeOf(durations)
  const view = operationDetails(Array.getUnsafe(operations(tree), 0))

  const notes = (lines: ReadonlyArray<Details.DetailLine>) =>
    Function.pipe(
      lines,
      Array.map(lineText),
      Array.filter((line) => line.startsWith("p50 ") || line.startsWith("≤ ")),
    )

  return {
    operation: notes(view.full),
    summary: lineText(Array.getUnsafe(view.summary, 4).line),
    span: Option.map(spanDetails(tree, "step-0", 0n), (shown) => notes(shown.full)),
  }
}

describe("the estimate note", () => {
  test("durations of 0 keep the ≤ bound but claim no accuracy relative to the true value", () => {
    const upperBoundOnly = ["p50 ≤1ns", "≤ upper bound only: min ≤ 0"]

    expect(claims([0, 0, 100])).toEqual({
      operation: upperBoundOnly,
      summary: "ended spans, all retained traces · ≤: upper bound only",
      span: Option.some(upperBoundOnly),
    })
  })

  test("negative durations keep the ≤ bound but claim no accuracy relative to the true value", () => {
    const upperBoundOnly = ["p50 ≤1ns", "≤ upper bound only: min ≤ 0"]

    expect(claims([-10, -10, 100])).toEqual({
      operation: upperBoundOnly,
      summary: "ended spans, all retained traces · ≤: upper bound only",
      span: Option.some(upperBoundOnly),
    })
  })

  test("positive durations claim a bound at most 7% above the true value", () => {
    const withinSevenPercent = ["p50 ≤10ns", "≤ log-bucket bound, 0–7% high"]

    expect(claims([10, 10, 100])).toEqual({
      operation: withinSevenPercent,
      summary: "ended spans, all retained traces · ≤: at most 7% high",
      span: Option.some(withinSevenPercent),
    })
  })
})
