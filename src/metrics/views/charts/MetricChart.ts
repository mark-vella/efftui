import * as Array from "effect/Array"
import * as Data from "effect/Data"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as String from "effect/String"

import * as Run from "@efftui/metrics/Run.ts"
import * as MetricsHistory from "@efftui/metrics/history.ts"
import * as MetricView from "@efftui/metrics/metric-view.ts"
import { spanText, segmentsFit } from "@efftui/metrics/text.ts"

import * as BarChart from "./BarChart.ts"
import { lineChart } from "./LineChart.ts"
import type { ChartSize } from "./LineChart.ts"

export type Point = {
  readonly at: DateTime.Utc
  readonly value: number
}

const secondsBetween = (earlier: DateTime.Utc, later: DateTime.Utc) =>
  earlier.pipe(DateTime.distance(later), Duration.toSeconds)

const quotientAt = (
  at: DateTime.Utc,
  parts: { readonly dividend: number; readonly divisor: number },
): Option.Option<Point> => {
  const point = { at, value: parts.dividend / parts.divisor }

  return Option.liftPredicate(point, (taken) => parts.divisor > 0 && globalThis.Number.isFinite(taken.value))
}

/** The change per second between each two polls, leaving out polls at the same time and rates that are not finite. */
export const ratesPerSecond = (samples: ReadonlyArray<MetricsHistory.Sample>): ReadonlyArray<Point> =>
  Function.pipe(
    Array.window(samples, 2),
    Array.map(([earlier, later]) =>
      quotientAt(later.at, { dividend: later.value - earlier.value, divisor: secondsBetween(earlier.at, later.at) }),
    ),
    Array.getSomes,
  )

export const meanWithinRange = (values: Array.NonEmptyReadonlyArray<number>) =>
  Number.clamp(Number.sumAll(Array.map(values, (value) => value / values.length)), {
    minimum: Array.min(values, Number.Order),
    maximum: Array.max(values, Number.Order),
  })

/** The mean of the observations made between each two polls, leaving out polls with none and means that are not finite. */
export const meansPerPoll = (samples: ReadonlyArray<MetricsHistory.ObservationsSample>): ReadonlyArray<Point> =>
  Function.pipe(
    Array.window(samples, 2),
    Array.map(([earlier, later]) =>
      quotientAt(later.at, { dividend: later.sum - earlier.sum, divisor: later.count - earlier.count }),
    ),
    Array.getSomes,
  )

const quantilePoints = (samples: ReadonlyArray<MetricsHistory.QuantilesSample>, index: number): ReadonlyArray<Point> =>
  Function.pipe(
    samples,
    Array.map((sample) =>
      Array.get(sample.quantiles, index).pipe(
        Option.flatMap((quantile) => quantile.value),
        Option.map((value) => ({ at: sample.at, value })),
      ),
    ),
    Array.getSomes,
  )

const latestQuantiles = (
  samples: ReadonlyArray<MetricsHistory.QuantilesSample>,
): ReadonlyArray<MetricsHistory.Quantile> =>
  Function.pipe(samples, Array.last, Option.match({ onNone: () => [], onSome: (sample) => sample.quantiles }))

const values = (points: ReadonlyArray<Point>) => Array.map(points, (point) => point.value)

const trendPoints: (series: MetricsHistory.SeriesHistory) => ReadonlyArray<Point> = MetricsHistory.SeriesHistory.match({
  Counter: (counter) => ratesPerSecond(counter.samples),
  Gauge: (gauge) => gauge.samples,
  Histogram: (histogram) => meansPerPoll(histogram.samples),
  Frequency: (frequency) => ratesPerSecond(frequency.samples),
  Summary: (summary) =>
    quantilePoints(summary.samples, MetricView.middleQuantileIndex(latestQuantiles(summary.samples))),
})

export const trendOf = (series: MetricsHistory.SeriesHistory): ReadonlyArray<number> => values(trendPoints(series))

export const counterRates = (samples: ReadonlyArray<MetricsHistory.Sample>) => ({
  last: Array.last(ratesPerSecond(samples)),
  overall: Option.gen(function* () {
    const first = yield* Array.head(samples)
    const last = yield* Array.last(samples)

    const rate = yield* quotientAt(last.at, {
      dividend: last.value - first.value,
      divisor: secondsBetween(first.at, last.at),
    })

    return { perSecond: rate.value, over: DateTime.distance(first.at, last.at) }
  }),
})

export const keptPolls: (series: MetricsHistory.SeriesHistory) => number = MetricsHistory.SeriesHistory.match({
  Counter: (counter) => counter.samples.length,
  Gauge: (gauge) => gauge.samples.length,
  Histogram: (histogram) => histogram.samples.length,
  Frequency: (frequency) => frequency.samples.length,
  Summary: (summary) => summary.samples.length,
})

const inUnit = (view: MetricView.MetricView, text: string) =>
  Option.match(view.unit, { onNone: () => text, onSome: (unit) => `${text} (${unit})` })

export type HistoryLine = {
  readonly points: ReadonlyArray<Point>
  readonly ink: Run.Ink
}

export type History = {
  readonly caption: Run.Row
  readonly lines: ReadonlyArray<HistoryLine>
  readonly empty: string
}

const oneLine = (caption: string, points: ReadonlyArray<Point>, empty: string): History => ({
  caption: [Run.run(caption, "muted")],
  lines: [{ points, ink: "line" }],
  empty,
})

const fromSecondPoll = (samples: ReadonlyArray<unknown>, text: { readonly what: string; readonly otherwise: string }) =>
  samples.length < 2 ? `The ${text.what} shows from the second poll.` : text.otherwise

const summaryHistory = (
  view: MetricView.MetricView,
  samples: ReadonlyArray<MetricsHistory.QuantilesSample>,
): History => {
  const quantiles = latestQuantiles(samples)

  const caption = Option.match(Option.all([Array.head(quantiles), Array.last(quantiles)]), {
    onNone: () => [Run.run(inUnit(view, "quantiles at each poll"), "muted")],
    onSome: ([low, high]): Run.Row => [
      Run.run(`${MetricView.quantileLabel(low.quantile)} ─`, "line"),
      Run.run("  ", "muted"),
      Run.run(`${MetricView.quantileLabel(high.quantile)} ─`, "secondLine"),
      Run.run(inUnit(view, "  at each poll"), "muted"),
    ],
  })

  return {
    caption,
    lines: [
      { points: quantilePoints(samples, 0), ink: "line" },
      { points: quantilePoints(samples, quantiles.length - 1), ink: "secondLine" },
    ],
    empty: "No quantile values yet.",
  }
}

const noFiniteValues = "No finite values yet."

export const historyOf: {
  (series: MetricsHistory.SeriesHistory): (view: MetricView.MetricView) => History
  (view: MetricView.MetricView, series: MetricsHistory.SeriesHistory): History
} = Function.dual(2, (view: MetricView.MetricView, series: MetricsHistory.SeriesHistory): History =>
  MetricsHistory.SeriesHistory.match(series, {
    Counter: (counter) =>
      oneLine(
        inUnit(view, "rate per second, per poll interval"),
        ratesPerSecond(counter.samples),
        fromSecondPoll(counter.samples, { what: "rate", otherwise: noFiniteValues }),
      ),
    Gauge: (gauge) => oneLine(inUnit(view, "value at each poll"), gauge.samples, noFiniteValues),
    Histogram: (histogram) =>
      oneLine(
        inUnit(view, "mean per poll interval"),
        meansPerPoll(histogram.samples),
        fromSecondPoll(histogram.samples, { what: "mean", otherwise: "No observations between polls yet." }),
      ),
    Frequency: (frequency) =>
      oneLine(
        "occurrences/s per poll interval",
        ratesPerSecond(frequency.samples),
        fromSecondPoll(frequency.samples, { what: "rate", otherwise: noFiniteValues }),
      ),
    Summary: (summary) => summaryHistory(view, summary.samples),
  }),
)

const axisRows = 2

export type HistoryPlot = {
  readonly rows: ReadonlyArray<Run.Row>
  readonly mostDrawn: number
  readonly mostPoints: number
}

const byTime = Order.mapInput(DateTime.Order, (point: Point) => point.at)

const agoText = (
  maybeReference: Option.Option<DateTime.Utc>,
  times: { readonly newest: DateTime.Utc; readonly at: DateTime.Utc },
) => {
  const from = Option.getOrElse(maybeReference, () => times.newest)

  if (DateTime.Equivalence(from, times.at)) {
    return Option.isSome(maybeReference) ? "last poll" : "newest"
  }

  return `−${times.at.pipe(DateTime.distance(from), spanText)}`
}

const axisLabels = (axis: {
  readonly labelColumns: number
  readonly plotColumns: number
  readonly oldestColumn: number
  readonly left: string
  readonly right: string
}) => {
  const room = axis.plotColumns - axis.right.length
  const start = Number.clamp(axis.oldestColumn, { minimum: 0, maximum: Number.max(room - axis.left.length - 1, 0) })

  const labels = () => {
    if (room - start - axis.left.length >= 1) {
      return `${Function.pipe(`${" ".repeat(start)}${axis.left}`, String.padEnd(room))}${axis.right}`
    }

    if (room >= 0) {
      return Function.pipe(axis.right, String.padStart(axis.plotColumns))
    }

    return axis.left.length <= axis.plotColumns ? axis.left : ""
  }

  return `${" ".repeat(axis.labelColumns + 1)}${labels()}`
}

export const plotHistory: {
  (size: ChartSize, maybeLastPoll: Option.Option<DateTime.Utc>): (history: History) => HistoryPlot
  (history: History, size: ChartSize, maybeLastPoll: Option.Option<DateTime.Utc>): HistoryPlot
} = Function.dual(3, (history: History, size: ChartSize, maybeLastPoll: Option.Option<DateTime.Utc>): HistoryPlot => {
  const plot = lineChart(
    Array.map(history.lines, (line) => ({ values: values(line.points), ink: line.ink })),
    { columns: size.columns, rows: size.rows - axisRows },
    MetricView.compactFormatFor,
  )

  const drawn = Array.flatMap(history.lines, (line, index) =>
    Array.takeRight(
      line.points,
      Function.pipe(
        plot.drawnPerLine,
        Array.get(index),
        Option.getOrElse(() => 0),
      ),
    ),
  )

  const mostDrawn = Array.reduce(plot.drawnPerLine, 0, Number.max)
  const mostPoints = Array.reduce(history.lines, 0, (most, line) => Number.max(most, line.points.length))

  const axis = Array.match(drawn, {
    onEmpty: () => [],
    onNonEmpty: (some): ReadonlyArray<Run.Row> => {
      const newest = Array.max(some, byTime).at

      return [
        [Run.run(`${" ".repeat(plot.labelColumns)}└${"─".repeat(plot.plotColumns)}`, "muted")],
        [
          Run.run(
            axisLabels({
              labelColumns: plot.labelColumns,
              plotColumns: plot.plotColumns,
              oldestColumn: plot.plotColumns - mostDrawn + 1,
              left: agoText(maybeLastPoll, { newest, at: Array.min(some, byTime).at }),
              right: agoText(maybeLastPoll, { newest, at: newest }),
            }),
            "muted",
          ),
        ],
      ]
    },
  })

  return Array.isReadonlyArrayEmpty(plot.rows)
    ? { rows: [], mostDrawn: 0, mostPoints }
    : { rows: [...plot.rows, ...axis], mostDrawn, mostPoints }
})

export const fewestHistoryRows = 2 + axisRows

const observationCount = (view: MetricView.MetricView) =>
  Number.sumAll(Array.map(view.buckets, (bucket) => bucket.count))

const rankText = (view: MetricView.MetricView, notation: MetricView.Notation) =>
  MetricView.RankBucket.$match({
    NoObservations: (noObservations) => `${MetricView.quantileLabel(noObservations.quantile)} n/a`,
    InBucket: (inBucket) =>
      Option.match(view.unit, {
        onNone: () =>
          `${MetricView.quantileLabel(inBucket.quantile)} ${Function.pipe(inBucket.bucket, MetricView.bucketLabelIn(notation))}`,
        onSome: (unit) =>
          `${MetricView.quantileLabel(inBucket.quantile)} ${Function.pipe(inBucket.bucket, MetricView.bucketLabelIn(notation))} ${unit}`,
      }),
  })

const rankSegments = (view: MetricView.MetricView, notation: MetricView.Notation): ReadonlyArray<string> =>
  Array.map(MetricView.RankQuantiles, (quantile) =>
    Function.pipe(MetricView.rankBucket(view.buckets, quantile), rankText(view, notation)),
  )

const countIn: Record<MetricView.Notation, (count: number) => string> = {
  whole: MetricView.formatNumber,
  compact: MetricView.formatCompactNumber,
}

const rankNote = (view: MetricView.MetricView, notation: MetricView.Notation): ReadonlyArray<string> => [
  "nearest-rank buckets, not values",
  `of ${countIn[notation](observationCount(view))} observations`,
  "since client start",
  ...MetricView.roundedBoundsNote(view.buckets, notation),
]

export const summaryNote: ReadonlyArray<string> = [
  "client-reported quantiles",
  "over the client's own window",
  "its size is not reported",
]

export type BarsForm = {
  readonly bars: ReadonlyArray<BarChart.Bar>
  readonly notes: ReadonlyArray<ReadonlyArray<string>>
}

export type Distribution = Data.TaggedEnum<{
  None: { readonly text: string }
  Waiting: { readonly text: string }
  Bars: {
    readonly caption: string
    readonly anchor: number
    readonly labels: BarChart.BarLabels
    readonly forms: Array.NonEmptyReadonlyArray<BarsForm>
  }
}>

export const Distribution = Data.taggedEnum<Distribution>()

const busiestIndex = (buckets: ReadonlyArray<MetricView.Bucket>) => {
  const most = Array.reduce(buckets, 0, (largest, bucket) => Number.max(largest, bucket.count))

  return Function.pipe(
    buckets,
    Array.findFirstIndex((bucket) => bucket.count === most),
    Option.getOrElse(() => 0),
  )
}

const countBar = (label: string, count: number): BarChart.Bar => ({
  label,
  value: count,
  valueText: MetricView.formatCompactNumber(count),
})

const bucketsIn = (
  view: MetricView.MetricView,
  buckets: ReadonlyArray<MetricView.Bucket>,
  notation: MetricView.Notation,
): BarsForm => ({
  bars: Array.map(buckets, (bucket) =>
    countBar(Function.pipe(bucket, MetricView.bucketLabelIn(notation)), bucket.count),
  ),
  notes: [rankSegments(view, notation), rankNote(view, notation)],
})

const numberedBuckets = (view: MetricView.MetricView, buckets: ReadonlyArray<MetricView.Bucket>): BarsForm => ({
  bars: Array.map(buckets, (bucket, index) => countBar(`#${index + 1}`, bucket.count)),
  notes: [
    Array.map(
      buckets,
      (bucket, index) => `#${index + 1} ${Function.pipe(bucket, MetricView.bucketLabelIn("compact"))}`,
    ),
    rankSegments(view, "compact"),
    rankNote(view, "compact"),
  ],
})

const histogramDistribution = (view: MetricView.MetricView, buckets: ReadonlyArray<MetricView.Bucket>): Distribution =>
  Array.some(buckets, (bucket) => bucket.count > 0)
    ? Distribution.Bars({
        caption: inUnit(view, "observations per bucket since client start"),
        anchor: busiestIndex(buckets),
        labels: "whole",
        forms: [bucketsIn(view, buckets, "whole"), bucketsIn(view, buckets, "compact"), numberedBuckets(view, buckets)],
      })
    : Distribution.Waiting({ text: "No observations yet." })

const summaryDistribution = (
  view: MetricView.MetricView,
  samples: ReadonlyArray<MetricsHistory.QuantilesSample>,
): Distribution => {
  const quantiles = latestQuantiles(samples)

  return Array.isReadonlyArrayEmpty(quantiles)
    ? Distribution.Waiting({ text: "The client reports no quantiles." })
    : Distribution.Bars({
        caption: inUnit(view, "quantiles at the last poll"),
        anchor: 0,
        labels: "cut",
        forms: [
          {
            bars: Array.map(quantiles, (reported) => ({
              label: MetricView.quantileLabel(reported.quantile),
              value: Option.getOrElse(reported.value, () => 0),
              valueText: Option.match(reported.value, { onNone: () => "n/a", onSome: MetricView.formatCompactNumber }),
            })),
            notes: [summaryNote],
          },
        ],
      })
}

export const distributionOf: {
  (series: MetricsHistory.SeriesHistory): (view: MetricView.MetricView) => Distribution
  (view: MetricView.MetricView, series: MetricsHistory.SeriesHistory): Distribution
} = Function.dual(2, (view: MetricView.MetricView, series: MetricsHistory.SeriesHistory): Distribution =>
  MetricsHistory.SeriesHistory.match(series, {
    Counter: () => Distribution.None({ text: "A counter has no distribution." }),
    Gauge: () => Distribution.None({ text: "A gauge has no distribution." }),
    Histogram: (histogram) => histogramDistribution(view, histogram.buckets),
    Frequency: (frequency) =>
      Array.isReadonlyArrayEmpty(frequency.occurrences)
        ? Distribution.Waiting({ text: "No occurrences yet." })
        : Distribution.Bars({
            caption: "occurrences per value since client start",
            anchor: 0,
            labels: "cut",
            forms: [
              {
                bars: Array.map(frequency.occurrences, (occurrence) => countBar(occurrence.label, occurrence.count)),
                notes: [],
              },
            ],
          }),
    Summary: (summary) => summaryDistribution(view, summary.samples),
  }),
)

const fits = (form: BarsForm, labels: BarChart.BarLabels, columns: number) =>
  (labels === "cut" || BarChart.wholeLabelsFit(form.bars, columns)) &&
  Array.every(form.notes, (segments) => segmentsFit(segments, columns))

const formFitting = (bars: Data.TaggedEnum.Value<Distribution, "Bars">, columns: number): BarsForm =>
  Function.pipe(
    bars.forms,
    Array.findFirst((form) => fits(form, bars.labels, columns)),
    Option.getOrElse(() => Array.lastNonEmpty(bars.forms)),
  )

export const distributionLines: {
  (
    columns: number,
    wrap: (segments: ReadonlyArray<string>, columns: number) => ReadonlyArray<string>,
  ): (distribution: Data.TaggedEnum.Value<Distribution, "Bars">) => ReadonlyArray<Run.Row>
  (
    distribution: Data.TaggedEnum.Value<Distribution, "Bars">,
    columns: number,
    wrap: (segments: ReadonlyArray<string>, columns: number) => ReadonlyArray<string>,
  ): ReadonlyArray<Run.Row>
} = Function.dual(
  3,
  (
    distribution: Data.TaggedEnum.Value<Distribution, "Bars">,
    columns: number,
    wrap: (segments: ReadonlyArray<string>, columns: number) => ReadonlyArray<string>,
  ): ReadonlyArray<Run.Row> => {
    const { bars, notes } = formFitting(distribution, columns)

    return [
      ...BarChart.barChart(bars, columns, distribution.labels),
      ...Array.flatMap(notes, (segments) =>
        Array.map(wrap(segments, columns), (line): Run.Row => [Run.run(line, "muted")]),
      ),
    ]
  },
)

/** `size` of `total` rows, resting around the row `anchor`. */
export type ScrolledWindow = {
  readonly anchor: number
  readonly size: number
  readonly total: number
}

type OffsetWindow = ScrolledWindow & { readonly offset: number }

const windowStart = (window: ScrolledWindow) =>
  Number.clamp(window.anchor - Math.floor((window.size - 1) / 2), {
    minimum: 0,
    maximum: Number.max(window.total - window.size, 0),
  })

export const scrolledStart = (window: OffsetWindow) =>
  Number.clamp(windowStart(window) + window.offset, {
    minimum: 0,
    maximum: Number.max(window.total - window.size, 0),
  })

export const clampedOffset = (window: OffsetWindow) => scrolledStart(window) - windowStart(window)
