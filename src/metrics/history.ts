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

import * as MetricView from "./metric-view.ts"

export const SamplesPerSeries = 120

export type Sample = typeof Sample.Type

const Sample = Schema.Struct({ at: Schema.DateTimeUtc, value: Schema.Finite })

export type ObservationsSample = typeof ObservationsSample.Type

const ObservationsSample = Schema.Struct({ at: Schema.DateTimeUtc, count: Schema.Finite, sum: Schema.Finite })

export type Quantile = typeof Quantile.Type

const Quantile = Schema.Struct({ quantile: Schema.Finite, value: Schema.Finite.pipe(Schema.OptionFromNullOr) })

export type QuantilesSample = typeof QuantilesSample.Type

const QuantilesSample = Schema.Struct({ at: Schema.DateTimeUtc, quantiles: Schema.Array(Quantile) })

const Occurrence = Schema.Struct({ label: Schema.String, count: Schema.Finite })

export type SeriesHistory = typeof SeriesHistory.Type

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
  Histogram: { buckets: Schema.Array(MetricView.Bucket), samples: Schema.Array(ObservationsSample) },
  Frequency: { occurrences: Schema.Array(Occurrence), samples: Schema.Array(Sample) },
  Summary: { samples: Schema.Array(QuantilesSample) },
})

export type MetricHistory = typeof MetricHistory.Type

/** The history of every series in the latest snapshot, by `MetricView.key`. */
export const MetricHistory = Schema.Record(Schema.String, SeriesHistory)

export const noHistory: MetricHistory = {}

const Series = Data.taggedEnum<SeriesHistory>()

const appended = <A>(samples: ReadonlyArray<A>, maybeSample: Option.Option<A>) =>
  Option.match(maybeSample, {
    onNone: () => samples,
    onSome: (taken) => Function.pipe(samples, Array.takeRight(SamplesPerSeries - 1), Array.append(taken)),
  })

const earlierSamples = <S extends { readonly samples: ReadonlyArray<unknown> }>(
  maybePrevious: Option.Option<SeriesHistory>,
  isKind: (series: SeriesHistory) => series is SeriesHistory & S,
): S["samples"] =>
  maybePrevious.pipe(Option.filter(isKind), Option.match({ onNone: () => [], onSome: (series) => series.samples }))

const isFiniteNumber = (value: number) => globalThis.Number.isFinite(value)

const finiteValue = (value: number | bigint) => Option.liftPredicate(globalThis.Number(value), isFiniteNumber)

const valueSample = (at: DateTime.Utc, value: number | bigint) =>
  finiteValue(value).pipe(Option.map((finite): Sample => ({ at, value: finite })))

const observationsSample = (at: DateTime.Utc, histogram: DevToolsSchema.Histogram["state"]) =>
  Option.liftPredicate(histogram.sum, isFiniteNumber).pipe(
    Option.map((finiteSum): ObservationsSample => ({ at, count: histogram.count, sum: finiteSum })),
  )

const byCountDescending = Order.mapInput(
  Order.flip(Order.Number),
  (occurrence: typeof Occurrence.Type) => occurrence.count,
)

const occurrencesOf = (occurrences: ReadonlyMap<string, number>) => {
  const labelled = Function.pipe(
    occurrences,
    Array.fromIterable,
    Array.map(([label, count]) => ({ label, count })),
  )

  return Array.sort(labelled, byCountDescending)
}

const quantilesOf = (quantiles: DevToolsSchema.Summary["state"]["quantiles"]) =>
  Array.map(quantiles, ([quantile, value]) => ({
    quantile,
    value: Option.fromUndefinedOr(value).pipe(Option.filter(isFiniteNumber)),
  }))

const nextSeries = (maybePrevious: Option.Option<SeriesHistory>, at: DateTime.Utc, metric: DevToolsSchema.Metric) =>
  Match.value(metric).pipe(
    Match.discriminatorsExhaustive("type")({
      Counter: (counter) =>
        Series.Counter({
          samples: appended(
            earlierSamples(maybePrevious, SeriesHistory.isAnyOf(["Counter"])),
            valueSample(at, counter.state.count),
          ),
        }),
      Gauge: (gauge) =>
        Series.Gauge({
          samples: appended(
            earlierSamples(maybePrevious, SeriesHistory.isAnyOf(["Gauge"])),
            valueSample(at, gauge.state.value),
          ),
        }),
      Histogram: (histogram) =>
        Series.Histogram({
          buckets: MetricView.bucketsOf(histogram.state),
          samples: appended(
            earlierSamples(maybePrevious, SeriesHistory.isAnyOf(["Histogram"])),
            observationsSample(at, histogram.state),
          ),
        }),
      Frequency: (frequency) => {
        const occurrences = occurrencesOf(frequency.state.occurrences)

        const total = Function.pipe(
          occurrences,
          Array.map((occurrence) => occurrence.count),
          Number.sumAll,
        )

        return Series.Frequency({
          occurrences,
          samples: appended(
            earlierSamples(maybePrevious, SeriesHistory.isAnyOf(["Frequency"])),
            Option.some({ at, value: total }),
          ),
        })
      },
      Summary: (summary) =>
        Series.Summary({
          samples: appended(
            earlierSamples(maybePrevious, SeriesHistory.isAnyOf(["Summary"])),
            Option.some({ at, quantiles: quantilesOf(summary.state.quantiles) }),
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
    Function.pipe(
      snapshot.metrics,
      Array.map((metric) => {
        const key = MetricView.seriesKey(metric)

        return [key, nextSeries(Record.get(history, key), at, metric)] as const
      }),
      Array.reverse,
      Record.fromEntries,
    ),
)
