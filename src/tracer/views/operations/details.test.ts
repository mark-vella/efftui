import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Option from "effect/Option"

import { operations } from "@efftui/tracer/OperationStats.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { spanDetails } from "@efftui/tracer/details.ts"
import { span, succeededBetween, ingestReported } from "@efftui/tracer/fixtures.ts"
import * as Details from "@efftui/ui/details.ts"

import { operationDetails } from "./details.ts"

const treeOf = (durations: ReadonlyArray<number>) =>
  Array.reduce(
    Array.map(durations, (nanos, index) =>
      span({ spanId: `step-${index}`, name: "step", status: succeededBetween("1000", `${1000 + nanos}`) }),
    ),
    SpanTree.empty,
    ingestReported,
  )

const lineText = Details.DetailLine.$match({
  Title: ({ text }) => text,
  Heading: ({ text }) => text,
  Text: ({ text }) => text,
  Fact: ({ label, value }) => `${label} ${value}`,
  Hint: ({ text }) => text,
  Blank: () => "",
})

const claims = (durations: ReadonlyArray<number>) => {
  const tree = treeOf(durations)
  const view = operationDetails(Array.getUnsafe(operations(tree), 0))

  const notes = (lines: ReadonlyArray<Details.DetailLine>) =>
    Array.filter(Array.map(lines, lineText), (line) => line.startsWith("p50 ") || line.startsWith("≤ "))

  return {
    operation: notes(view.full),
    summary: lineText(Array.getUnsafe(view.summary, 4).line),
    span: Option.map(spanDetails(tree, "step-0", 0n), ({ full }) => notes(full)),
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
