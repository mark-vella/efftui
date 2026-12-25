import * as Array from "effect/Array"
import * as Data from "effect/Data"
import type * as DateTime from "effect/DateTime"
import * as Function from "effect/Function"
import * as Match from "effect/Match"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import type * as DevToolsSchema from "effect/devtools/DevToolsSchema"

import { Bucket, bucketsOf, seriesKey } from "./metric-view.ts"

export const SamplesPerSeries = 120

const Sample = Schema.Struct({ at: Schema.DateTimeUtc, value: Schema.Finite })

export type Sample = typeof Sample.Type

const ObservationsSample = Schema.Struct({ at: Schema.DateTimeUtc, count: Schema.Finite, sum: Schema.Finite })

export type ObservationsSample = typeof ObservationsSample.Type

const Quantile = Schema.Struct({ quantile: Schema.Finite, value: Schema.OptionFromNullOr(Schema.Finite) })

export type Quantile = typeof Quantile.Type

const QuantilesSample = Schema.Struct({ at: Schema.DateTimeUtc, quantiles: Schema.Array(Quantile) })

export type QuantilesSample = typeof QuantilesSample.Type

const Occurrence = Schema.Struct({ label: Schema.String, count: Schema.Finite })

/**
 * The samples one metric series reported, one per poll, oldest first.
 *
 * - `Counter`: the cumulative count. `Gauge`: the value.
 * - `Histogram`: the count and sum of observations, and the latest buckets.
 * - `Frequency`: the total occurrences, and the latest occurrences by value, most frequent first.
 * - `Summary`: the quantile values.
 *
 * A poll whose value or histogram sum is not finite adds no sample, and a quantile whose value is not finite has none.
 */
export const SeriesHistory = Schema.TaggedUnion({
  Counter: { samples: Schema.Array(Sample) },
  Gauge: { samples: Schema.Array(Sample) },
  Histogram: { buckets: Schema.Array(Bucket), samples: Schema.Array(ObservationsSample) },
  Frequency: { occurrences: Schema.Array(Occurrence), samples: Schema.Array(Sample) },
  Summary: { samples: Schema.Array(QuantilesSample) },
})

export type SeriesHistory = typeof SeriesHistory.Type

/** The history of every series in the latest snapshot, by `MetricView.key`. */
export const MetricHistory = Schema.Record(Schema.String, SeriesHistory)

export type MetricHistory = typeof MetricHistory.Type

export const noHistory: MetricHistory = {}

const Series = Data.taggedEnum<SeriesHistory>()

const appended = <A>(samples: ReadonlyArray<A>, sample: Option.Option<A>) =>
  Option.match(sample, {
    onNone: () => samples,
    onSome: (taken) => Array.append(Array.takeRight(samples, SamplesPerSeries - 1), taken),
  })

const earlierSamples = <S extends { readonly samples: ReadonlyArray<unknown> }>(
  previous: Option.Option<SeriesHistory>,
  isKind: (series: SeriesHistory) => series is SeriesHistory & S,
): S["samples"] =>
  previous.pipe(Option.filter(isKind), Option.match({ onNone: () => [], onSome: (series) => series.samples }))

const isFiniteNumber = (value: number) => globalThis.Number.isFinite(value)

const finiteValue = (value: number | bigint) => Option.liftPredicate(globalThis.Number(value), isFiniteNumber)

const valueSample = (at: DateTime.Utc, value: number | bigint) =>
  Option.map(finiteValue(value), (finite): Sample => ({ at, value: finite }))

const observationsSample = (at: DateTime.Utc, { count, sum }: DevToolsSchema.Histogram["state"]) =>
  Option.map(Option.liftPredicate(sum, isFiniteNumber), (finiteSum): ObservationsSample => ({
    at,
    count,
    sum: finiteSum,
  }))

const byCountDescending = Order.mapInput(
  Order.flip(Order.Number),
  (occurrence: typeof Occurrence.Type) => occurrence.count,
)

const occurrencesOf = (occurrences: ReadonlyMap<string, number>) =>
  Array.sort(
    Array.map(Array.fromIterable(occurrences), ([label, count]) => ({ label, count })),
    byCountDescending,
  )

const quantilesOf = (quantiles: DevToolsSchema.Summary["state"]["quantiles"]) =>
  Array.map(quantiles, ([quantile, value]) => ({
    quantile,
    value: Option.filter(Option.fromUndefinedOr(value), isFiniteNumber),
  }))

const nextSeries = (previous: Option.Option<SeriesHistory>, at: DateTime.Utc, metric: DevToolsSchema.Metric) =>
  Match.value(metric).pipe(
    Match.discriminatorsExhaustive("type")({
      Counter: ({ state }) =>
        Series.Counter({
          samples: appended(earlierSamples(previous, SeriesHistory.isAnyOf(["Counter"])), valueSample(at, state.count)),
        }),
      Gauge: ({ state }) =>
        Series.Gauge({
          samples: appended(earlierSamples(previous, SeriesHistory.isAnyOf(["Gauge"])), valueSample(at, state.value)),
        }),
      Histogram: ({ state }) =>
        Series.Histogram({
          buckets: bucketsOf(state),
          samples: appended(
            earlierSamples(previous, SeriesHistory.isAnyOf(["Histogram"])),
            observationsSample(at, state),
          ),
        }),
      Frequency: ({ state }) => {
        const occurrences = occurrencesOf(state.occurrences)

        return Series.Frequency({
          occurrences,
          samples: appended(
            earlierSamples(previous, SeriesHistory.isAnyOf(["Frequency"])),
            Option.some({ at, value: Number.sumAll(Array.map(occurrences, (occurrence) => occurrence.count)) }),
          ),
        })
      },
      Summary: ({ state }) =>
        Series.Summary({
          samples: appended(
            earlierSamples(previous, SeriesHistory.isAnyOf(["Summary"])),
            Option.some({ at, quantiles: quantilesOf(state.quantiles) }),
          ),
        }),
    }),
  )

/**
 * `history` with one more sample per series of `snapshot`, polled `at`. A series missing from the snapshot is
 * forgotten, and of two identical series the first wins, as in the views.
 */
export const recordSnapshot: {
  (snapshot: DevToolsSchema.MetricsSnapshot, at: DateTime.Utc): (history: MetricHistory) => MetricHistory
  (history: MetricHistory, snapshot: DevToolsSchema.MetricsSnapshot, at: DateTime.Utc): MetricHistory
} = Function.dual(
  3,
  (history: MetricHistory, snapshot: DevToolsSchema.MetricsSnapshot, at: DateTime.Utc): MetricHistory =>
    Record.fromEntries(
      Array.reverse(
        Array.map(snapshot.metrics, (metric) => {
          const key = seriesKey(metric)

          return [key, nextSeries(Record.get(history, key), at, metric)] as const
        }),
      ),
    ),
)
