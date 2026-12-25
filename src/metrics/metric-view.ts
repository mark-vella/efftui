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

export const MetricRow = Schema.Struct({ label: Schema.String, value: Schema.String })

export type MetricRow = typeof MetricRow.Type

export const LabelForm = Schema.TaggedUnion({
  Name: {},
  Interval: { compact: Schema.String },
})

export type LabelForm = typeof LabelForm.Type

export const DetailRow = Schema.Struct({
  label: Schema.String,
  labelForm: LabelForm,
  value: Schema.String,
  compactValue: Schema.String,
})

export type DetailRow = typeof DetailRow.Type

export const Bucket = Schema.Struct({
  lower: Schema.OptionFromNullOr(Schema.Finite),
  upper: Schema.OptionFromNullOr(Schema.Finite),
  count: Schema.Finite,
})

export type Bucket = typeof Bucket.Type

export const Observations = Schema.Struct({
  count: Schema.Finite,
  // The Dev Tools protocol sends these as Schema.Number, and a histogram or summary can observe a non-finite value.
  sum: Schema.Number,
  min: Schema.Number,
  max: Schema.Number,
})

export type Observations = typeof Observations.Type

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
  description: Schema.OptionFromNullOr(Schema.String),
  unit: Schema.OptionFromNullOr(Schema.String),
  tags: Schema.Array(MetricRow),
  headline: Schema.String,
  compactHeadline: Schema.String,
  details: Schema.Array(DetailRow),
  observations: Schema.OptionFromNullOr(Observations),
  buckets: Schema.Array(Bucket),
})

export type MetricView = typeof MetricView.Type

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
export const formatCompactNumber: Format = (value) => zeroOr(notationOf(value))(value)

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

  return roundedMagnitude(value) >= compactMeanFrom ? formatInCompactNotation(value) : zeroOr(formatMean)(value)
}

/** A format for every one of `values` in the one notation `formatCompactNumber` gives the largest in magnitude. */
export const compactFormatFor = (values: ReadonlyArray<number>): ((value: number) => string) =>
  zeroOr(notationOf(Array.reduce(values, 0, (largest, value) => Number.max(largest, Math.abs(value)))))

const withUnit = (unit: Unit, text: string) =>
  Option.match(unit, { onNone: () => text, onSome: (suffix) => `${text} ${suffix}` })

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

const valueRow = (label: string, unit: Unit, value: number | bigint) =>
  detailRow(label, (format) => withUnit(unit, format(value)))

const observedRow = (label: string, unit: Unit, count: number, value: number) =>
  count === 0 ? detailRow(label, () => NoData) : valueRow(label, unit, value)

const byLabel = Order.mapInput(Order.String, (entry: readonly [string, unknown]) => entry[0])

const observationRows = (unit: Unit, state: Observations) => [
  valueRow("Count", Option.none(), state.count),
  valueRow("Sum", unit, state.sum),
  observedRow("Min", unit, state.count, state.min),
  observedRow("Max", unit, state.count, state.max),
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
  Array.some(buckets, ({ lower, upper }) =>
    Array.some([...Option.toArray(lower), ...Option.toArray(upper)], (bound) => !isShownExactly(bound, notation)),
  )

export const roundedBoundsNote: {
  (notation: Notation): (buckets: ReadonlyArray<Bucket>) => ReadonlyArray<string>
  (buckets: ReadonlyArray<Bucket>, notation: Notation): ReadonlyArray<string>
} = Function.dual(2, (buckets: ReadonlyArray<Bucket>, notation: Notation): ReadonlyArray<string> =>
  boundsRounded(buckets, notation) ? ["bounds rounded outward"] : [],
)

export const bucketLabelIn =
  (notation: Notation) =>
  ({ lower, upper }: Pick<Bucket, "lower" | "upper">) =>
    Option.match(Option.all([lower, upper]), {
      onSome: ([above, atMost]) => `(${lowerBound[notation](above)}, ${upperBound[notation](atMost)}]`,
      onNone: () =>
        Option.match(lower, {
          onSome: (above) => `> ${lowerBound[notation](above)}`,
          onNone: () =>
            Option.match(upper, {
              onSome: (atMost) => `≤ ${upperBound[notation](atMost)}`,
              onNone: () => `(${formatNumber(-Infinity)}, ${formatNumber(Infinity)})`,
            }),
        }),
    })

export const bucketLabel = bucketLabelIn("whole")

const withOverflowBucket = (state: DevToolsSchema.Histogram["state"]) =>
  Option.match(Array.last(state.buckets), {
    onNone: () => state.buckets,
    onSome: ([upper]) =>
      globalThis.Number.isFinite(upper) ? Array.append(state.buckets, [Infinity, state.count] as const) : state.buckets,
  })

/**
 * The buckets of a histogram, each with its own count, ending with an unbounded bucket for the observations above the
 * last bound.
 */
export const bucketsOf = (state: DevToolsSchema.Histogram["state"]): ReadonlyArray<Bucket> =>
  Array.mapAccum(
    withOverflowBucket(state),
    { lower: Option.none<number>(), below: 0 },
    ({ lower, below }, [upper, cumulative]) => {
      const bound = Option.liftPredicate(upper, globalThis.Number.isFinite)

      return [
        { lower: bound, below: cumulative },
        { lower, upper: bound, count: cumulative - below },
      ]
    },
  )[1]

const bucketRow = (unit: Unit, bucket: Bucket) =>
  detailRow(
    withUnit(unit, bucketLabel(bucket)),
    (format) => format(bucket.count),
    LabelForm.cases.Interval.make({ compact: withUnit(unit, bucketLabelIn("compact")(bucket)) }),
  )

const bucketRows = (unit: Unit, state: DevToolsSchema.Histogram["state"]) =>
  Array.map(bucketsOf(state), (bucket) => bucketRow(unit, bucket))

export const quantileLabel = (quantile: number) => `p${formatNumber(quantile * 100)}`

const quantileRow = (label: string, unit: Unit, value: number | undefined) =>
  Option.match(Option.fromUndefinedOr(value), {
    onNone: () => detailRow(label, () => NoData),
    onSome: (observed) => valueRow(label, unit, observed),
  })

/** The index of the quantile a summary's headline names: the middle one, or the lower of the two middle ones. */
export const middleQuantileIndex = (quantiles: ReadonlyArray<unknown>) => Math.floor((quantiles.length - 1) / 2)

type HeadlineFormats = {
  readonly value: Format
  readonly mean: Format
}

const headlineOf = (formats: HeadlineFormats, unit: Unit, metric: DevToolsSchema.Metric) => {
  const formatted = (value: number | bigint) => withUnit(unit, formats.value(value))

  const formattedIfObserved = (value: number | undefined) =>
    Option.match(Option.fromUndefinedOr(value), { onNone: () => NoData, onSome: formatted })

  return Match.value(metric).pipe(
    Match.discriminatorsExhaustive("type")({
      Counter: ({ state }) => formatted(state.count),
      Gauge: ({ state }) => formatted(state.value),
      Frequency: ({ state }) => formatted(Number.sumAll(state.occurrences.values())),
      Histogram: ({ state }) =>
        `${state.count === 0 ? NoData : withUnit(unit, formats.mean(state.sum / state.count))} (mean)`,
      Summary: ({ state }) =>
        Option.match(Array.get(state.quantiles, middleQuantileIndex(state.quantiles)), {
          onNone: () => NoData,
          onSome: ([quantile, value]) => `${formattedIfObserved(value)} (${quantileLabel(quantile)})`,
        }),
    }),
  )
}

const detailsOf = (unit: Unit, metric: DevToolsSchema.Metric) =>
  Match.value(metric).pipe(
    Match.discriminatorsExhaustive("type")({
      Counter: () => [],
      Gauge: () => [],
      Frequency: ({ state }) =>
        Array.map(Array.sort(Array.fromIterable(state.occurrences), byLabel), ([label, count]) =>
          valueRow(label, unit, count),
        ),
      Histogram: ({ state }) => [...observationRows(unit, state), ...bucketRows(unit, state)],
      Summary: ({ state }) => [
        ...Array.map(state.quantiles, ([quantile, value]) => quantileRow(quantileLabel(quantile), unit, value)),
        ...observationRows(unit, state),
      ],
    }),
  )

const observationsOf = (metric: DevToolsSchema.Metric): Option.Option<Observations> =>
  Match.value(metric).pipe(
    Match.discriminatorsExhaustive("type")({
      Counter: () => Option.none(),
      Gauge: () => Option.none(),
      Frequency: () => Option.none(),
      Histogram: ({ state: { count, sum, min, max } }) => Option.some({ count, sum, min, max }),
      Summary: ({ state: { count, sum, min, max } }) => Option.some({ count, sum, min, max }),
    }),
  )

const bucketsOfMetric = (metric: DevToolsSchema.Metric): ReadonlyArray<Bucket> =>
  metric.type === "Histogram" ? bucketsOf(metric.state) : []

const SeriesIdentity = Schema.Tuple([
  Schema.String,
  Schema.String,
  Schema.NullOr(Schema.String),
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
  const unit = Array.findFirst(UnitAttributes, (name) => Record.get(attributes, name))

  return {
    key: seriesKey(metric),
    id: metric.id,
    type: metric.type,
    description: Option.fromNullishOr(metric.description),
    unit,
    tags: Function.pipe(
      Record.toEntries(attributes),
      Array.filter(([name]) => !Array.contains(UnitAttributes, name)),
      Array.map(([name, value]) => row(name, value)),
    ),
    headline: headlineOf({ value: formatNumber, mean: formatMean }, unit, metric),
    compactHeadline: headlineOf({ value: formatCompactNumber, mean: formatCompactMean }, unit, metric),
    details: detailsOf(unit, metric),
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
    Array.map(snapshot.metrics, toMetricView),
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
  const observations = Number.sumAll(Array.map(buckets, (bucket) => bucket.count))
  const rank = Math.max(Math.ceil(quantile * observations), 1)

  const reached = Array.findFirst(
    Array.zip(
      buckets,
      Array.drop(
        Array.scan(buckets, 0, (below, bucket) => below + bucket.count),
        1,
      ),
    ),
    ([, running]) => running >= rank,
  )

  return reached.pipe(
    Option.filter(() => observations > 0),
    Option.match({
      onNone: () => RankBucket.NoObservations({ quantile }),
      onSome: ([bucket]) => RankBucket.InBucket({ quantile, bucket, observations }),
    }),
  )
})
