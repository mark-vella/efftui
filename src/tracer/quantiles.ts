import * as Array from "effect/Array"

import * as Details from "@efftui/ui/details.ts"

import * as DurationBuckets from "./DurationBuckets.ts"
import type { Latency } from "./OperationStats.ts"
import { estimateText } from "./span-text.ts"

export const quantileValue = (quantile: number, estimate: DurationBuckets.QuantileEstimate) =>
  DurationBuckets.QuantileEstimate.$is("Longest")(estimate)
    ? `= max ${estimateText(estimate)} (n < ${DurationBuckets.fewestBelowLongest(quantile)})`
    : estimateText(estimate)

type Quantile = {
  readonly label: string
  readonly quantile: number
  readonly of: (latency: Latency) => DurationBuckets.QuantileEstimate
}

export const quantiles: ReadonlyArray<Quantile> = [
  { label: "p50", quantile: 0.5, of: (latency) => latency.p50 },
  { label: "p95", quantile: 0.95, of: (latency) => latency.p95 },
  { label: "p99", quantile: 0.99, of: (latency) => latency.p99 },
]

const valueOf = (latency: Latency, { quantile, of }: Quantile) => quantileValue(quantile, of(latency))

export const quantileFacts = (latency: Latency) =>
  Array.map(quantiles, (shown) => Details.fact(shown.label, valueOf(latency, shown)))

export const someQuantile = (latency: Latency, is: (estimate: DurationBuckets.QuantileEstimate) => boolean) =>
  Array.some(quantiles, ({ of }) => is(of(latency)))

const isAtMost = DurationBuckets.QuantileEstimate.$is("AtMost")

export const isAbove = DurationBuckets.QuantileEstimate.$is("Above")

type BoundNote = { readonly full: string; readonly short: string }

const withinSevenPercent: BoundNote = {
  full: "≤ log-bucket bound, 0–7% high",
  short: "≤: at most 7% high",
}

const upperBoundOnly: BoundNote = {
  full: "≤ upper bound only: min ≤ 0",
  short: "≤: upper bound only",
}

const lowerBoundOnly: BoundNote = {
  full: "> lower bound, no % guarantee",
  short: ">: lower bound only",
}

export const boundNotes = (latency: Latency): ReadonlyArray<BoundNote> => [
  ...(someQuantile(latency, isAtMost) ? [latency.min > 0 ? withinSevenPercent : upperBoundOnly] : []),
  ...(someQuantile(latency, isAbove) ? [lowerBoundOnly] : []),
]

export const estimateNote = (latency: Latency): ReadonlyArray<string> =>
  Array.map(boundNotes(latency), ({ full }) => full)
