import * as Array from "effect/Array"
import * as Data from "effect/Data"
import * as Function from "effect/Function"
import * as Match from "effect/Match"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import type * as DevToolsSchema from "effect/devtools/DevToolsSchema"

export type MetricRow = typeof MetricRow.Type

export const MetricRow = Schema.Struct({ label: Schema.String, value: Schema.String })

export type LabelForm = typeof LabelForm.Type

export const LabelForm = Schema.TaggedUnion({
  Name: {},
  Interval: { compact: Schema.String },
})

export type DetailRow = typeof DetailRow.Type

export const DetailRow = Schema.Struct({
  label: Schema.String,
  labelForm: LabelForm,
  value: Schema.String,
  compactValue: Schema.String,
})

export type Bucket = typeof Bucket.Type

export const Bucket = Schema.Struct({
  lower: Schema.Finite.pipe(Schema.OptionFromNullOr),
  upper: Schema.Finite.pipe(Schema.OptionFromNullOr),
  count: Schema.Finite,
})

export type Observations = typeof Observations.Type

export const Observations = Schema.Struct({
  count: Schema.Finite,
  // The Dev Tools protocol sends these as Schema.Number, and a histogram or summary can observe a non-finite value.
  sum: Schema.Number,
  min: Schema.Number,
  max: Schema.Number,
})

export type MetricView = typeof MetricView.Type

/**
 * One metric series of a snapshot, formatted for display.
 *
 * - `key`: unique within the views of one snapshot (type, id, description and attributes).
 * - `unit`: the `unit` or `time_unit` attribute, appended to every formatted value.
 * - `tags`: the remaining attributes.
 * - `headline`: the one-line value; the mean for histograms and the middle quantile for summaries.
 * - `compactHeadline`: the headline in `formatCompactNumber` notation, and a mean of a thousand or more as `1.23K`, for
 *   narrow columns.
 */
export const MetricView = Schema.Struct({
  key: Schema.String,
  id: Schema.String,
  type: Schema.Literals(["Counter", "Gauge", "Histogram", "Frequency", "Summary"]),
  description: Schema.String.pipe(Schema.OptionFromNullOr),
  unit: Schema.String.pipe(Schema.OptionFromNullOr),
  tags: Schema.Array(MetricRow),
  headline: Schema.String,
  compactHeadline: Schema.String,
  details: Schema.Array(DetailRow),
  observations: Observations.pipe(Schema.OptionFromNullOr),
  buckets: Schema.Array(Bucket),
})

export const typeGlyphs = {
  Counter: "C",
  Gauge: "G",
  Histogram: "H",
  Frequency: "F",
  Summary: "S",
} as const satisfies Record<MetricView["type"], string>

type Unit = Option.Option<string>

const UnitAttributes = ["unit", "time_unit"]

const NoData = "n/a"

const numberFormat = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
  maximumSignificantDigits: 3,
  roundingPriority: "morePrecision",
})

export const formatNumber = (value: number | bigint) => numberFormat.format(value)

const significantDigits = 3

const compactFormat = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumSignificantDigits: significantDigits,
})

const scientificFormat = new Intl.NumberFormat("en-US", {
  notation: "scientific",
  maximumSignificantDigits: significantDigits,
})

export type Format = (value: number | bigint) => string

const formatInCompactNotation: Format = (value) => compactFormat.format(value)

const formatInScientificNotation: Format = (value) => scientificFormat.format(value)

const roundedMagnitude = (value: number | bigint) =>
  Math.abs(globalThis.Number(globalThis.Number(value).toPrecision(significantDigits)))

type Scale = "standard" | "compact" | "scientific"

const scaleOf = (value: number | bigint): Scale => {
  const magnitude = roundedMagnitude(value)

  if (magnitude >= 1e15 || (magnitude > 0 && magnitude < 1e-4)) {
    return "scientific"
  }

  return magnitude >= 1e6 ? "compact" : "standard"
}

const nearest: Record<Scale, Format> = {
  standard: formatNumber,
  compact: formatInCompactNotation,
  scientific: formatInScientificNotation,
}

const notationOf = (value: number | bigint): Format => nearest[scaleOf(value)]

const zeroOr =
  (format: Format): Format =>
  (value) =>
    value === 0 || value === 0n ? "0" : format(value)

/**
 * `value` as `formatNumber` shows it, but in millions to trillions as `1.5M`, and beyond or near zero as `3E40`, chosen
 * by the value as rounded to three significant digits (so `999,999,999,999,999` reads `1E15`).
 */
export const formatCompactNumber: Format = (value) => Function.pipe(value, zeroOr(notationOf(value)))

const meanFormat = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
  minimumSignificantDigits: significantDigits,
  maximumSignificantDigits: significantDigits,
  roundingPriority: "morePrecision",
})

const formatMean: Format = (value) => meanFormat.format(value)

const compactMeanFrom = 1e3

const formatCompactMean: Format = (value) => {
  if (scaleOf(value) !== "standard") {
    return formatCompactNumber(value)
  }

  return roundedMagnitude(value) >= compactMeanFrom
    ? formatInCompactNotation(value)
    : Function.pipe(value, zeroOr(formatMean))
}

/** A format for every one of `values` in the one notation `formatCompactNumber` gives the largest in magnitude. */
export const compactFormatFor = (values: ReadonlyArray<number>): ((value: number) => string) =>
  Function.pipe(
    values,
    Array.reduce(0, (largest, value) => Number.max(largest, Math.abs(value))),
    notationOf,
    zeroOr,
  )

const withUnit = (maybeUnit: Unit, text: string) =>
  Option.match(maybeUnit, { onNone: () => text, onSome: (suffix) => `${text} ${suffix}` })

const row = (label: string, value: string): MetricRow => ({ label, value })

const detailRow = (
  label: string,
  text: (format: Format) => string,
  labelForm: LabelForm = LabelForm.cases.Name.make({}),
): DetailRow => ({
  label,
  labelForm,
  value: text(formatNumber),
  compactValue: text(formatCompactNumber),
})

const valueRow = (label: string, maybeUnit: Unit, value: number | bigint) =>
  detailRow(label, (format) => withUnit(maybeUnit, format(value)))

const observedRow = (
  label: string,
  observed: { readonly unit: Unit; readonly count: number; readonly value: number },
) => (observed.count === 0 ? detailRow(label, () => NoData) : valueRow(label, observed.unit, observed.value))

const byLabel = Order.mapInput(Order.String, (entry: readonly [string, unknown]) => entry[0])

const observationRows = (maybeUnit: Unit, state: Observations) => [
  valueRow("Count", Option.none(), state.count),
  valueRow("Sum", maybeUnit, state.sum),
  observedRow("Min", { unit: maybeUnit, count: state.count, value: state.min }),
  observedRow("Max", { unit: maybeUnit, count: state.count, value: state.max }),
]

export type Notation = "whole" | "compact"

const digitsIn: Record<Notation, number> = { whole: 6, compact: significantDigits }

const outward = (roundingMode: "floor" | "ceil"): Record<Notation, (bound: number) => string> => {
  const whole = new Intl.NumberFormat("en-US", { maximumSignificantDigits: digitsIn.whole, roundingMode })

  const scaled: Record<Scale, Intl.NumberFormat> = {
    standard: new Intl.NumberFormat("en-US", { maximumSignificantDigits: significantDigits, roundingMode }),
    compact: new Intl.NumberFormat("en-US", {
      notation: "compact",
      maximumSignificantDigits: significantDigits,
      roundingMode,
    }),
    scientific: new Intl.NumberFormat("en-US", {
      notation: "scientific",
      maximumSignificantDigits: significantDigits,
      roundingMode,
    }),
  }

  return {
    whole: (bound) => whole.format(bound),
    compact: zeroOr((bound) => scaled[scaleOf(bound)].format(bound)),
  }
}

const lowerBound = outward("floor")

const upperBound = outward("ceil")

const isShownExactly = (bound: number, notation: Notation) =>
  globalThis.Number(bound.toPrecision(digitsIn[notation])) === bound

const boundsRounded = (buckets: ReadonlyArray<Bucket>, notation: Notation) =>
  Array.some(buckets, (bucket) =>
    Array.some(Array.getSomes([bucket.lower, bucket.upper]), (bound) => !isShownExactly(bound, notation)),
  )

export const roundedBoundsNote: {
  (notation: Notation): (buckets: ReadonlyArray<Bucket>) => ReadonlyArray<string>
  (buckets: ReadonlyArray<Bucket>, notation: Notation): ReadonlyArray<string>
} = Function.dual(2, (buckets: ReadonlyArray<Bucket>, notation: Notation): ReadonlyArray<string> =>
  boundsRounded(buckets, notation) ? ["bounds rounded outward"] : [],
)

export const bucketLabelIn = (notation: Notation) => (bucket: Pick<Bucket, "lower" | "upper">) =>
  Option.match(Option.all([bucket.lower, bucket.upper]), {
    onSome: ([above, atMost]) => `(${lowerBound[notation](above)}, ${upperBound[notation](atMost)}]`,
    onNone: () =>
      Option.match(bucket.lower, {
        onSome: (above) => `> ${lowerBound[notation](above)}`,
        onNone: () =>
          Option.match(bucket.upper, {
            onSome: (atMost) => `≤ ${upperBound[notation](atMost)}`,
            onNone: () => `(${formatNumber(-Infinity)}, ${formatNumber(Infinity)})`,
          }),
      }),
  })

export const bucketLabel = bucketLabelIn("whole")

const withOverflowBucket = (state: DevToolsSchema.Histogram["state"]) =>
  Function.pipe(
    state.buckets,
    Array.last,
    Option.match({
      onNone: () => state.buckets,
      onSome: ([upper]) =>
        globalThis.Number.isFinite(upper)
          ? Array.append(state.buckets, [Infinity, state.count] as const)
          : state.buckets,
    }),
  )

/**
 * The buckets of a histogram, each with its own count, ending with an unbounded bucket for the observations above the
 * last bound.
 */
export const bucketsOf = (state: DevToolsSchema.Histogram["state"]): ReadonlyArray<Bucket> =>
  Array.mapAccum(
    withOverflowBucket(state),
    { lower: Option.none<number>(), below: 0 },
    (reached, [upper, cumulative]) => {
      const maybeBound = Option.liftPredicate(upper, globalThis.Number.isFinite)

      return [
        { lower: maybeBound, below: cumulative },
        { lower: reached.lower, upper: maybeBound, count: cumulative - reached.below },
      ]
    },
  )[1]

const bucketRow = (maybeUnit: Unit, bucket: Bucket) =>
  detailRow(
    withUnit(maybeUnit, bucketLabel(bucket)),
    (format) => format(bucket.count),
    LabelForm.cases.Interval.make({ compact: withUnit(maybeUnit, Function.pipe(bucket, bucketLabelIn("compact"))) }),
  )

const bucketRows = (maybeUnit: Unit, state: DevToolsSchema.Histogram["state"]) =>
  Array.map(bucketsOf(state), (bucket) => bucketRow(maybeUnit, bucket))

export const quantileLabel = (quantile: number) => `p${formatNumber(quantile * 100)}`

const quantileRow = (label: string, maybeUnit: Unit, value: number | undefined) =>
  Option.match(Option.fromUndefinedOr(value), {
    onNone: () => detailRow(label, () => NoData),
    onSome: (observed) => valueRow(label, maybeUnit, observed),
  })

/** The index of the quantile a summary's headline names: the middle one, or the lower of the two middle ones. */
export const middleQuantileIndex = (quantiles: ReadonlyArray<unknown>) => Math.floor((quantiles.length - 1) / 2)

type HeadlineFormats = {
  readonly value: Format
  readonly mean: Format
}

const headlineOf = (formats: HeadlineFormats, maybeUnit: Unit, metric: DevToolsSchema.Metric) => {
  const formatted = (value: number | bigint) => withUnit(maybeUnit, formats.value(value))

  const formattedIfObserved = (value: number | undefined) =>
    Option.match(Option.fromUndefinedOr(value), { onNone: () => NoData, onSome: formatted })

  return Match.value(metric).pipe(
    Match.discriminatorsExhaustive("type")({
      Counter: (counter) => formatted(counter.state.count),
      Gauge: (gauge) => formatted(gauge.state.value),
      Frequency: (frequency) => formatted(Number.sumAll(frequency.state.occurrences.values())),
      Histogram: (histogram) =>
        `${histogram.state.count === 0 ? NoData : withUnit(maybeUnit, formats.mean(histogram.state.sum / histogram.state.count))} (mean)`,
      Summary: (summary) =>
        Function.pipe(
          summary.state.quantiles,
          Array.get(middleQuantileIndex(summary.state.quantiles)),
          Option.match({
            onNone: () => NoData,
            onSome: ([quantile, value]) => `${formattedIfObserved(value)} (${quantileLabel(quantile)})`,
          }),
        ),
    }),
  )
}

const detailsOf = (maybeUnit: Unit, metric: DevToolsSchema.Metric) =>
  Match.value(metric).pipe(
    Match.discriminatorsExhaustive("type")({
      Counter: () => [],
      Gauge: () => [],
      Frequency: (frequency) => {
        const inLabelOrder = Array.sort(Array.fromIterable(frequency.state.occurrences), byLabel)

        return Array.map(inLabelOrder, ([label, count]) => valueRow(label, maybeUnit, count))
      },
      Histogram: (histogram) => [
        ...observationRows(maybeUnit, histogram.state),
        ...bucketRows(maybeUnit, histogram.state),
      ],
      Summary: (summary) => [
        ...Array.map(summary.state.quantiles, ([quantile, value]) =>
          quantileRow(quantileLabel(quantile), maybeUnit, value),
        ),
        ...observationRows(maybeUnit, summary.state),
      ],
    }),
  )

const observationsOf = (metric: DevToolsSchema.Metric): Option.Option<Observations> =>
  Match.value(metric).pipe(
    Match.discriminatorsExhaustive("type")({
      Counter: () => Option.none(),
      Gauge: () => Option.none(),
      Frequency: () => Option.none(),
      Histogram: (histogram) =>
        Option.some({
          count: histogram.state.count,
          sum: histogram.state.sum,
          min: histogram.state.min,
          max: histogram.state.max,
        }),
      Summary: (summary) =>
        Option.some({
          count: summary.state.count,
          sum: summary.state.sum,
          min: summary.state.min,
          max: summary.state.max,
        }),
    }),
  )

const bucketsOfMetric = (metric: DevToolsSchema.Metric): ReadonlyArray<Bucket> =>
  metric.type === "Histogram" ? bucketsOf(metric.state) : []

const SeriesIdentity = Schema.Tuple([
  Schema.String,
  Schema.String,
  Schema.String.pipe(Schema.NullOr),
  Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
])

const encodeSeriesIdentity = Function.flow(
  Schema.encodeResult(Schema.fromJsonString(SeriesIdentity)),
  Result.getOrThrow,
)

export const seriesKey = (metric: DevToolsSchema.Metric) =>
  encodeSeriesIdentity([
    metric.type,
    metric.id,
    metric.description ?? null,
    Array.sort(Record.toEntries(metric.attributes ?? {}), byLabel),
  ])

const toMetricView = (metric: DevToolsSchema.Metric): MetricView => {
  const attributes = metric.attributes ?? {}
  const maybeUnit = Array.findFirst(UnitAttributes, (name) => Record.get(attributes, name))

  return {
    key: seriesKey(metric),
    id: metric.id,
    type: metric.type,
    description: Option.fromNullishOr(metric.description),
    unit: maybeUnit,
    tags: Function.pipe(
      attributes,
      Record.toEntries,
      Array.filter(([name]) => !Array.contains(UnitAttributes, name)),
      Array.map(([name, value]) => row(name, value)),
    ),
    headline: headlineOf({ value: formatNumber, mean: formatMean }, maybeUnit, metric),
    compactHeadline: headlineOf({ value: formatCompactNumber, mean: formatCompactMean }, maybeUnit, metric),
    details: detailsOf(maybeUnit, metric),
    observations: observationsOf(metric),
    buckets: bucketsOfMetric(metric),
  }
}

const byIdThenKey = Order.combine(
  Order.mapInput(Order.String, (view: MetricView) => view.id),
  Order.mapInput(Order.String, (view: MetricView) => view.key),
)

/**
 * The display views of a metrics snapshot, sorted by id and deduplicated by series (the first of two identical
 * series wins). Series that share an id but differ in description or attributes are all kept.
 */
export const toMetricViews = (snapshot: DevToolsSchema.MetricsSnapshot): ReadonlyArray<MetricView> =>
  Function.pipe(
    snapshot.metrics,
    Array.map(toMetricView),
    (views) => Array.sort(views, byIdThenKey),
    Array.dedupeWith((self, that) => self.key === that.key),
  )

export const RankQuantiles = [0.5, 0.95, 0.99] as const

export type RankBucket = Data.TaggedEnum<{
  NoObservations: { readonly quantile: number }
  InBucket: { readonly quantile: number; readonly bucket: Bucket; readonly observations: number }
}>

export const RankBucket = Data.taggedEnum<RankBucket>()

export const rankBucket: {
  (quantile: number): (buckets: ReadonlyArray<Bucket>) => RankBucket
  (buckets: ReadonlyArray<Bucket>, quantile: number): RankBucket
} = Function.dual(2, (buckets: ReadonlyArray<Bucket>, quantile: number): RankBucket => {
  const observations = Function.pipe(
    buckets,
    Array.map((bucket) => bucket.count),
    Number.sumAll,
  )

  const rank = Math.max(Math.ceil(quantile * observations), 1)

  const runningTotals = Array.scan(buckets, 0, (below, bucket) => below + bucket.count)

  const maybeReached = Function.pipe(
    buckets,
    Array.zip(Array.drop(runningTotals, 1)),
    Array.findFirst(([, running]) => running >= rank),
  )

  return maybeReached.pipe(
    Option.filter(() => observations > 0),
    Option.match({
      onNone: () => RankBucket.NoObservations({ quantile }),
      onSome: ([bucket]) => RankBucket.InBucket({ quantile, bucket, observations }),
    }),
  )
})
