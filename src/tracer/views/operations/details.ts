import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"

import * as DurationBuckets from "@efftui/tracer/DurationBuckets.ts"
import * as OperationStats from "@efftui/tracer/OperationStats.ts"
import * as Quantiles from "@efftui/tracer/quantiles.ts"
import { estimateText, shortDuration } from "@efftui/tracer/span-text.ts"
import * as Details from "@efftui/ui/details.ts"

import { shortRate } from "./OperationsTable.ts"

const isLongest = DurationBuckets.QuantileEstimate.$is("Longest")

const shortValue = (estimate: DurationBuckets.QuantileEstimate) =>
  isLongest(estimate) ? `= max ${estimateText(estimate)}` : estimateText(estimate)

const quantilesText = (latency: OperationStats.Latency, separator: string) =>
  Function.pipe(
    Quantiles.quantiles,
    Array.map((shown) => `${shown.label} ${shortValue(shown.of(latency))}`),
    Array.join(separator),
  )

const countsText = (operation: OperationStats.Operation) =>
  Array.join(
    [
      `${Option.match(operation.latency, { onNone: () => 0, onSome: (latency) => latency.ended })} ended`,
      `${operation.failed} failed${Option.match(OperationStats.errorRate(operation), { onNone: () => "", onSome: (rate) => ` (${shortRate(rate)} of ended)` })}`,
      `${operation.running} running`,
    ],
    " · ",
  )

const lastSeenLines = (operation: OperationStats.Operation) =>
  operation.lastSeen > 0 ? [Details.text(`${operation.lastSeen} last seen running`, "warning")] : []

const latencyLines = (latency: OperationStats.Latency) => [
  ...Quantiles.quantileFacts(latency),
  Details.fact("min", shortDuration(latency.min)),
  Details.fact("max", shortDuration(latency.max)),
  ...Array.map(Quantiles.estimateNote(latency), (note) => Details.text(note, "muted")),
]

const timeLines = (latency: OperationStats.Latency) => [
  Details.fact("total", shortDuration(latency.total)),
  Details.fact("self", shortDuration(latency.self)),
  Details.text("total merges same-name nesting", "muted"),
  Details.text("self leaves out child span time", "muted"),
]

const openBucketLines = [Details.text("A > bound is the lower edge"), Details.text("of the open last bucket.")]

const estimatorLines = (latency: OperationStats.Latency) => [
  Details.text("Nearest rank over log buckets"),
  Details.text("with 40 buckets per decade."),
  Details.text("A ≤ bound is a bucket's top,"),
  Details.text("cut to max and rounded up."),
  ...(Quantiles.someQuantile(latency, Quantiles.isAbove) ? openBucketLines : []),
  Details.text("Spans count once they end."),
]

const noLatency = [Details.text("No span of this name ended yet.", "muted")]

export const operationDetails = (operation: OperationStats.Operation): Details.DetailsView => ({
  title: "Selected operation",
  full: [
    Details.title(operation.name),
    Details.text(countsText(operation)),
    ...lastSeenLines(operation),
    ...Option.match(operation.latency, {
      onNone: () => [Details.blank, ...noLatency],
      onSome: (latency) => [
        ...Details.group("Latency · retained ended spans", latencyLines(latency)),
        ...Details.group("Time", timeLines(latency)),
        ...Details.group("How these are estimated", estimatorLines(latency)),
      ],
    }),
  ],
  summary: [
    { line: Details.title(operation.name), rank: 0 },
    { line: Details.text(countsText(operation)), rank: 1 },
    ...Array.map(lastSeenLines(operation), (line) => ({ line, rank: 1 })),
    ...Option.match(operation.latency, {
      onNone: () => [{ line: Details.text("no span of this name has ended yet", "muted"), rank: 2 }],
      onSome: (latency) => [
        { line: Details.text(quantilesText(latency, " · ")), rank: 2 },
        {
          line: Details.text(
            `min ${shortDuration(latency.min)} · max ${shortDuration(latency.max)} · total ${shortDuration(latency.total)}`,
          ),
          rank: 3,
        },
        {
          line: Details.text(
            Array.join(
              [
                "ended spans, all retained traces",
                ...Array.map(Quantiles.boundNotes(latency), (boundNote) => boundNote.short),
              ],
              " · ",
            ),
            "muted",
          ),
          rank: 4,
        },
      ],
    }),
  ],
})

export const noOperationDetails: Details.DetailsView = {
  title: "Selected operation",
  full: [Details.text("No span names yet.", "muted")],
  summary: [{ line: Details.text("No span names yet.", "muted"), rank: 0 }],
}
