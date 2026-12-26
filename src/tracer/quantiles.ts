import * as Array from "effect/Array"
import * as Function from "effect/Function"

import * as Details from "@efftui/ui/details.ts"

import * as DurationBuckets from "./DurationBuckets.ts"
import type { Latency } from "./OperationStats.ts"
import { estimateText } from "./span-text.ts"

const isLongest = DurationBuckets.QuantileEstimate.$is("Longest")

export const quantileValue: {
  (estimate: DurationBuckets.QuantileEstimate): (quantile: number) => string
  (quantile: number, estimate: DurationBuckets.QuantileEstimate): string
} = Function.dual(2, (quantile: number, estimate: DurationBuckets.QuantileEstimate): string =>
  isLongest(estimate)
    ? `= max ${estimateText(estimate)} (n < ${DurationBuckets.fewestBelowLongest(quantile)})`
    : estimateText(estimate),
)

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

const valueOf = (latency: Latency, asked: Quantile) => quantileValue(asked.quantile, asked.of(latency))

export const quantileFacts = (latency: Latency) =>
  Array.map(quantiles, (shown) => Details.fact(shown.label, valueOf(latency, shown)))

export const someQuantile: {
  (is: (estimate: DurationBuckets.QuantileEstimate) => boolean): (latency: Latency) => boolean
  (latency: Latency, is: (estimate: DurationBuckets.QuantileEstimate) => boolean): boolean
} = Function.dual(2, (latency: Latency, is: (estimate: DurationBuckets.QuantileEstimate) => boolean): boolean =>
  Array.some(quantiles, (quantile) => is(quantile.of(latency))),
)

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

const atMostNote = (latency: Latency) => (latency.min > 0 ? withinSevenPercent : upperBoundOnly)

export const boundNotes = (latency: Latency): ReadonlyArray<BoundNote> => [
  ...(someQuantile(latency, isAtMost) ? [atMostNote(latency)] : []),
  ...(someQuantile(latency, isAbove) ? [lowerBoundOnly] : []),
]

export const estimateNote: (latency: Latency) => ReadonlyArray<string> = Function.flow(
  boundNotes,
  Array.map((boundNote) => boundNote.full),
)
