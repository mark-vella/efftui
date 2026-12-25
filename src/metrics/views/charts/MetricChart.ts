import * as Array from "effect/Array"
import * as Data from "effect/Data"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as String from "effect/String"

import { run } from "@efftui/metrics/Run.ts"
import type { Ink, Row } from "@efftui/metrics/Run.ts"
import { SeriesHistory } from "@efftui/metrics/history.ts"
import type { ObservationsSample, Quantile, QuantilesSample, Sample } from "@efftui/metrics/history.ts"
import {
  bucketLabelIn,
  compactFormatFor,
  formatCompactNumber,
  formatNumber,
  middleQuantileIndex,
  quantileLabel,
  RankBucket,
  rankBucket,
  RankQuantiles,
  roundedBoundsNote,
} from "@efftui/metrics/metric-view.ts"
import type { Bucket, MetricView, Notation } from "@efftui/metrics/metric-view.ts"
import { spanText, segmentsFit } from "@efftui/metrics/text.ts"

import { barChart, wholeLabelsFit } from "./BarChart.ts"
import type { Bar, BarLabels } from "./BarChart.ts"
import { lineChart } from "./LineChart.ts"
import type { ChartSize } from "./LineChart.ts"

export type Point = {
  readonly at: DateTime.Utc
  readonly value: number
}

const secondsBetween = (earlier: DateTime.Utc, later: DateTime.Utc) =>
  earlier.pipe(DateTime.distance(later), Duration.toSeconds)

const quotientAt = (at: DateTime.Utc, dividend: number, divisor: number): ReadonlyArray<Point> => {
  const value = dividend / divisor

  return divisor > 0 && globalThis.Number.isFinite(value) ? [{ at, value }] : []
}

/** The change per second between each two polls, leaving out polls at the same time and rates that are not finite. */
export const ratesPerSecond = (samples: ReadonlyArray<Sample>): ReadonlyArray<Point> =>
  Function.pipe(
    Array.window(samples, 2),
    Array.flatMap(([earlier, later]) =>
      quotientAt(later.at, later.value - earlier.value, secondsBetween(earlier.at, later.at)),
    ),
  )

export const meanWithinRange = (values: Array.NonEmptyReadonlyArray<number>) =>
  Number.clamp(Number.sumAll(Array.map(values, (value) => value / values.length)), {
    minimum: Array.min(values, Number.Order),
    maximum: Array.max(values, Number.Order),
  })

/** The mean of the observations made between each two polls, leaving out polls with none and means that are not finite. */
export const meansPerPoll = (samples: ReadonlyArray<ObservationsSample>): ReadonlyArray<Point> =>
  Function.pipe(
    Array.window(samples, 2),
    Array.flatMap(([earlier, later]) => quotientAt(later.at, later.sum - earlier.sum, later.count - earlier.count)),
  )

const quantilePoints = (samples: ReadonlyArray<QuantilesSample>, index: number): ReadonlyArray<Point> =>
  Array.getSomes(
    Array.map(samples, ({ at, quantiles }) =>
      Array.get(quantiles, index).pipe(
        Option.flatMap((quantile) => quantile.value),
        Option.map((value) => ({ at, value })),
      ),
    ),
  )

const latestQuantiles = (samples: ReadonlyArray<QuantilesSample>): ReadonlyArray<Quantile> =>
  Option.match(Array.last(samples), { onNone: () => [], onSome: (sample) => sample.quantiles })

const values = (points: ReadonlyArray<Point>) => Array.map(points, (point) => point.value)

const trendPoints: (series: SeriesHistory) => ReadonlyArray<Point> = SeriesHistory.match({
  Counter: ({ samples }) => ratesPerSecond(samples),
  Gauge: ({ samples }) => samples,
  Histogram: ({ samples }) => meansPerPoll(samples),
  Frequency: ({ samples }) => ratesPerSecond(samples),
  Summary: ({ samples }) => quantilePoints(samples, middleQuantileIndex(latestQuantiles(samples))),
})

export const trendOf = (series: SeriesHistory): ReadonlyArray<number> => values(trendPoints(series))

export const counterRates = (samples: ReadonlyArray<Sample>) => ({
  last: Array.last(ratesPerSecond(samples)),
  overall: Option.flatMap(Option.all([Array.head(samples), Array.last(samples)]), ([first, last]) =>
    Option.map(
      Array.head(quotientAt(last.at, last.value - first.value, secondsBetween(first.at, last.at))),
      (rate) => ({
        perSecond: rate.value,
        over: DateTime.distance(first.at, last.at),
      }),
    ),
  ),
})

export const keptPolls: (series: SeriesHistory) => number = SeriesHistory.match({
  Counter: ({ samples }) => samples.length,
  Gauge: ({ samples }) => samples.length,
  Histogram: ({ samples }) => samples.length,
  Frequency: ({ samples }) => samples.length,
  Summary: ({ samples }) => samples.length,
})

const inUnit = (view: MetricView, text: string) =>
  Option.match(view.unit, { onNone: () => text, onSome: (unit) => `${text} (${unit})` })

export type HistoryLine = {
  readonly points: ReadonlyArray<Point>
  readonly ink: Ink
}

export type History = {
  readonly caption: Row
  readonly lines: ReadonlyArray<HistoryLine>
  readonly empty: string
}

const oneLine = (caption: string, points: ReadonlyArray<Point>, empty: string): History => ({
  caption: [run(caption, "muted")],
  lines: [{ points, ink: "line" }],
  empty,
})

const fromSecondPoll = (samples: ReadonlyArray<unknown>, what: string, otherwise: string) =>
  samples.length < 2 ? `The ${what} shows from the second poll.` : otherwise

const summaryHistory = (view: MetricView, samples: ReadonlyArray<QuantilesSample>): History => {
  const quantiles = latestQuantiles(samples)

  const caption = Option.match(Option.all([Array.head(quantiles), Array.last(quantiles)]), {
    onNone: () => [run(inUnit(view, "quantiles at each poll"), "muted")],
    onSome: ([low, high]): Row => [
      run(`${quantileLabel(low.quantile)} ─`, "line"),
      run("  ", "muted"),
      run(`${quantileLabel(high.quantile)} ─`, "secondLine"),
      run(inUnit(view, "  at each poll"), "muted"),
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
  (series: SeriesHistory): (view: MetricView) => History
  (view: MetricView, series: SeriesHistory): History
} = Function.dual(2, (view: MetricView, series: SeriesHistory): History =>
  SeriesHistory.match(series, {
    Counter: ({ samples }) =>
      oneLine(
        inUnit(view, "rate per second, per poll interval"),
        ratesPerSecond(samples),
        fromSecondPoll(samples, "rate", noFiniteValues),
      ),
    Gauge: ({ samples }) => oneLine(inUnit(view, "value at each poll"), samples, noFiniteValues),
    Histogram: ({ samples }) =>
      oneLine(
        inUnit(view, "mean per poll interval"),
        meansPerPoll(samples),
        fromSecondPoll(samples, "mean", "No observations between polls yet."),
      ),
    Frequency: ({ samples }) =>
      oneLine(
        "occurrences/s per poll interval",
        ratesPerSecond(samples),
        fromSecondPoll(samples, "rate", noFiniteValues),
      ),
    Summary: ({ samples }) => summaryHistory(view, samples),
  }),
)

const axisRows = 2

export type HistoryPlot = {
  readonly rows: ReadonlyArray<Row>
  readonly mostDrawn: number
  readonly mostPoints: number
}

const byTime = Order.mapInput(DateTime.Order, (point: Point) => point.at)

const agoText = (reference: Option.Option<DateTime.Utc>, newest: DateTime.Utc, at: DateTime.Utc) => {
  const from = Option.getOrElse(reference, () => newest)

  if (DateTime.Equivalence(from, at)) {
    return Option.isSome(reference) ? "last poll" : "newest"
  }

  return `−${at.pipe(DateTime.distance(from), spanText)}`
}

const axisLabels = (labelColumns: number, plotColumns: number, oldestColumn: number, left: string, right: string) => {
  const room = plotColumns - right.length
  const start = Number.clamp(oldestColumn, { minimum: 0, maximum: Number.max(room - left.length - 1, 0) })

  const labels = () => {
    if (room - start - left.length >= 1) {
      return `${String.padEnd(room)(`${" ".repeat(start)}${left}`)}${right}`
    }

    if (room >= 0) {
      return String.padStart(plotColumns)(right)
    }

    return left.length <= plotColumns ? left : ""
  }

  return `${" ".repeat(labelColumns + 1)}${labels()}`
}

export const plotHistory: {
  (size: ChartSize, lastPoll: Option.Option<DateTime.Utc>): (history: History) => HistoryPlot
  (history: History, size: ChartSize, lastPoll: Option.Option<DateTime.Utc>): HistoryPlot
} = Function.dual(3, (history: History, size: ChartSize, lastPoll: Option.Option<DateTime.Utc>): HistoryPlot => {
  const plot = lineChart(
    Array.map(history.lines, (line) => ({ values: values(line.points), ink: line.ink })),
    { columns: size.columns, rows: size.rows - axisRows },
    compactFormatFor,
  )

  const drawn = Array.flatMap(history.lines, (line, index) =>
    Array.takeRight(
      line.points,
      Option.getOrElse(Array.get(plot.drawnPerLine, index), () => 0),
    ),
  )

  const mostDrawn = Array.reduce(plot.drawnPerLine, 0, Number.max)
  const mostPoints = Array.reduce(history.lines, 0, (most, line) => Number.max(most, line.points.length))

  const axis = Array.match(drawn, {
    onEmpty: () => [],
    onNonEmpty: (some): ReadonlyArray<Row> => {
      const newest = Array.max(some, byTime).at

      return [
        [run(`${" ".repeat(plot.labelColumns)}└${"─".repeat(plot.plotColumns)}`, "muted")],
        [
          run(
            axisLabels(
              plot.labelColumns,
              plot.plotColumns,
              plot.plotColumns - mostDrawn + 1,
              agoText(lastPoll, newest, Array.min(some, byTime).at),
              agoText(lastPoll, newest, newest),
            ),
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

const observationCount = (view: MetricView) => Number.sumAll(Array.map(view.buckets, (bucket) => bucket.count))

const rankText = (view: MetricView, notation: Notation) =>
  RankBucket.$match({
    NoObservations: ({ quantile }) => `${quantileLabel(quantile)} n/a`,
    InBucket: ({ quantile, bucket }) =>
      Option.match(view.unit, {
        onNone: () => `${quantileLabel(quantile)} ${bucketLabelIn(notation)(bucket)}`,
        onSome: (unit) => `${quantileLabel(quantile)} ${bucketLabelIn(notation)(bucket)} ${unit}`,
      }),
  })

const rankSegments = (view: MetricView, notation: Notation): ReadonlyArray<string> =>
  Array.map(RankQuantiles, (quantile) => rankText(view, notation)(rankBucket(view.buckets, quantile)))

const countIn: Record<Notation, (count: number) => string> = { whole: formatNumber, compact: formatCompactNumber }

const rankNote = (view: MetricView, notation: Notation): ReadonlyArray<string> => [
  "nearest-rank buckets, not values",
  `of ${countIn[notation](observationCount(view))} observations`,
  "since client start",
  ...roundedBoundsNote(view.buckets, notation),
]

export const summaryNote: ReadonlyArray<string> = [
  "client-reported quantiles",
  "over the client's own window",
  "its size is not reported",
]

export type BarsForm = {
  readonly bars: ReadonlyArray<Bar>
  readonly notes: ReadonlyArray<ReadonlyArray<string>>
}

export type Distribution = Data.TaggedEnum<{
  None: { readonly text: string }
  Waiting: { readonly text: string }
  Bars: {
    readonly caption: string
    readonly anchor: number
    readonly labels: BarLabels
    readonly forms: Array.NonEmptyReadonlyArray<BarsForm>
  }
}>

export const Distribution = Data.taggedEnum<Distribution>()

const busiestIndex = (buckets: ReadonlyArray<Bucket>) => {
  const most = Array.reduce(buckets, 0, (largest, bucket) => Number.max(largest, bucket.count))

  return Option.getOrElse(
    Array.findFirstIndex(buckets, (bucket) => bucket.count === most),
    () => 0,
  )
}

const countBar = (label: string, count: number): Bar => ({ label, value: count, valueText: formatCompactNumber(count) })

const bucketsIn = (view: MetricView, buckets: ReadonlyArray<Bucket>, notation: Notation): BarsForm => ({
  bars: Array.map(buckets, (bucket) => countBar(bucketLabelIn(notation)(bucket), bucket.count)),
  notes: [rankSegments(view, notation), rankNote(view, notation)],
})

const numberedBuckets = (view: MetricView, buckets: ReadonlyArray<Bucket>): BarsForm => ({
  bars: Array.map(buckets, (bucket, index) => countBar(`#${index + 1}`, bucket.count)),
  notes: [
    Array.map(buckets, (bucket, index) => `#${index + 1} ${bucketLabelIn("compact")(bucket)}`),
    rankSegments(view, "compact"),
    rankNote(view, "compact"),
  ],
})

const histogramDistribution = (view: MetricView, buckets: ReadonlyArray<Bucket>): Distribution =>
  Array.some(buckets, (bucket) => bucket.count > 0)
    ? Distribution.Bars({
        caption: inUnit(view, "observations per bucket since client start"),
        anchor: busiestIndex(buckets),
        labels: "whole",
        forms: [bucketsIn(view, buckets, "whole"), bucketsIn(view, buckets, "compact"), numberedBuckets(view, buckets)],
      })
    : Distribution.Waiting({ text: "No observations yet." })

const summaryDistribution = (view: MetricView, samples: ReadonlyArray<QuantilesSample>): Distribution => {
  const quantiles = latestQuantiles(samples)

  return Array.isReadonlyArrayEmpty(quantiles)
    ? Distribution.Waiting({ text: "The client reports no quantiles." })
    : Distribution.Bars({
        caption: inUnit(view, "quantiles at the last poll"),
        anchor: 0,
        labels: "cut",
        forms: [
          {
            bars: Array.map(quantiles, ({ quantile, value }) => ({
              label: quantileLabel(quantile),
              value: Option.getOrElse(value, () => 0),
              valueText: Option.match(value, { onNone: () => "n/a", onSome: formatCompactNumber }),
            })),
            notes: [summaryNote],
          },
        ],
      })
}

export const distributionOf: {
  (series: SeriesHistory): (view: MetricView) => Distribution
  (view: MetricView, series: SeriesHistory): Distribution
} = Function.dual(2, (view: MetricView, series: SeriesHistory): Distribution =>
  SeriesHistory.match(series, {
    Counter: () => Distribution.None({ text: "A counter has no distribution." }),
    Gauge: () => Distribution.None({ text: "A gauge has no distribution." }),
    Histogram: ({ buckets }) => histogramDistribution(view, buckets),
    Frequency: ({ occurrences }) =>
      Array.isReadonlyArrayEmpty(occurrences)
        ? Distribution.Waiting({ text: "No occurrences yet." })
        : Distribution.Bars({
            caption: "occurrences per value since client start",
            anchor: 0,
            labels: "cut",
            forms: [{ bars: Array.map(occurrences, ({ label, count }) => countBar(label, count)), notes: [] }],
          }),
    Summary: ({ samples }) => summaryDistribution(view, samples),
  }),
)

const fits = (form: BarsForm, labels: BarLabels, columns: number) =>
  (labels === "cut" || wholeLabelsFit(form.bars, columns)) &&
  Array.every(form.notes, (segments) => segmentsFit(segments, columns))

const formFitting = ({ labels, forms }: Data.TaggedEnum.Value<Distribution, "Bars">, columns: number): BarsForm =>
  Option.getOrElse(
    Array.findFirst(forms, (form) => fits(form, labels, columns)),
    () => Array.lastNonEmpty(forms),
  )

export const distributionLines: {
  (
    columns: number,
    wrap: (segments: ReadonlyArray<string>, columns: number) => ReadonlyArray<string>,
  ): (distribution: Data.TaggedEnum.Value<Distribution, "Bars">) => ReadonlyArray<Row>
  (
    distribution: Data.TaggedEnum.Value<Distribution, "Bars">,
    columns: number,
    wrap: (segments: ReadonlyArray<string>, columns: number) => ReadonlyArray<string>,
  ): ReadonlyArray<Row>
} = Function.dual(
  3,
  (
    distribution: Data.TaggedEnum.Value<Distribution, "Bars">,
    columns: number,
    wrap: (segments: ReadonlyArray<string>, columns: number) => ReadonlyArray<string>,
  ): ReadonlyArray<Row> => {
    const { bars, notes } = formFitting(distribution, columns)

    return [
      ...barChart(bars, columns, distribution.labels),
      ...Array.flatMap(notes, (segments) => Array.map(wrap(segments, columns), (line): Row => [run(line, "muted")])),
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
