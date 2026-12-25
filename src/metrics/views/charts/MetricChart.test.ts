import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as DevToolsSchema from "effect/devtools/DevToolsSchema"

import { rowText } from "@efftui/metrics/Run.ts"
import * as MetricsHistory from "@efftui/metrics/history.ts"
import { toMetricViews } from "@efftui/metrics/metric-view.ts"
import type { MetricView } from "@efftui/metrics/metric-view.ts"
import { wrapSegments } from "@efftui/metrics/text.ts"
import * as MetricsApp from "@efftui/testing/metrics-app.ts"
import { chartsSplit, ChartsSplit } from "@efftui/ui/layout-budget.ts"

import type { ChartSize } from "./LineChart.ts"
import * as MetricChart from "./MetricChart.ts"

const latency = (
  [atMost10, atMost20]: readonly [number, number],
  observed: { readonly count: number; readonly sum: number },
) =>
  MetricsApp.observedHistogram(
    "latency",
    [
      [10, atMost10],
      [20, atMost20],
    ],
    observed,
    { unit: "ms" },
  )

const polls: ReadonlyArray<ReadonlyArray<DevToolsSchema.Metric>> = [
  [
    MetricsApp.counter("requests", 0),
    MetricsApp.gauge("in_flight", 1),
    latency([0, 0], { count: 0, sum: 0 }),
    MetricsApp.frequency("status", { "200": 1 }),
    MetricsApp.summary("query", [
      [0.5, undefined],
      [0.99, undefined],
    ]),
  ],
  [
    MetricsApp.counter("requests", 2),
    MetricsApp.gauge("in_flight", 3),
    latency([2, 3], { count: 4, sum: 50 }),
    MetricsApp.frequency("status", { "200": 3, "500": 1 }),
    MetricsApp.summary("query", [
      [0.5, 10],
      [0.99, 30],
    ]),
  ],
  [
    MetricsApp.counter("requests", 6),
    MetricsApp.gauge("in_flight", 2),
    latency([2, 5], { count: 6, sum: 90 }),
    MetricsApp.frequency("status", { "200": 6, "500": 2 }),
    MetricsApp.summary("query", [
      [0.5, 12],
      [0.99, 20],
    ]),
  ],
]

const latestPoll = Function.pipe(polls, Array.last, Option.getOrThrow)

const snapshotOf = (metrics: ReadonlyArray<DevToolsSchema.Metric>) => DevToolsSchema.MetricsSnapshot.make({ metrics })

const history: MetricsHistory.MetricHistory = Array.reduce(polls, MetricsHistory.noHistory, (recorded, metrics, poll) =>
  MetricsHistory.recordSnapshot(recorded, snapshotOf(metrics), DateTime.makeUnsafe(poll * 500)),
)

const viewOf = (id: string): MetricView =>
  Function.pipe(
    latestPoll,
    snapshotOf,
    toMetricViews,
    Array.findFirst((view) => view.id === id),
    Option.getOrThrow,
  )

const seriesOf = (id: string) => Record.get(history, viewOf(id).key)

const lastPollAt = (recorded: MetricsHistory.MetricHistory) =>
  Function.pipe(
    recorded,
    Record.values,
    Array.reduce(Option.none<DateTime.Utc>(), (maybeLatest, series) =>
      Array.last(samplesOf(series)).pipe(
        Option.map((sample) => sample.at),
        Option.orElse(() => maybeLatest),
      ),
    ),
  )

const samplesOf = (series: MetricsHistory.SeriesHistory): ReadonlyArray<{ readonly at: DateTime.Utc }> => series.samples

const plotted = (
  view: MetricView,
  series: MetricsHistory.SeriesHistory,
  area: ChartSize,
  maybeLastPoll = Option.none<DateTime.Utc>(),
) => {
  const seriesHistory = MetricChart.historyOf(view, series)

  return [
    rowText(seriesHistory.caption),
    ...Array.map(MetricChart.plotHistory(seriesHistory, area, maybeLastPoll).rows, rowText),
  ]
}

const distributed = (view: MetricView, series: MetricsHistory.SeriesHistory, columns: number) =>
  MetricChart.Distribution.$match(MetricChart.distributionOf(view, series), {
    None: (none) => [none.text],
    Waiting: (waiting) => [waiting.text],
    Bars: (bars) => [bars.caption, ...Array.map(MetricChart.distributionLines(bars, columns, wrapSegments), rowText)],
  })

const drawn = (id: string, area: ChartSize) =>
  plotted(viewOf(id), Option.getOrThrow(seriesOf(id)), area, lastPollAt(history))

const at = (millis: number) => DateTime.makeUnsafe(millis)

const recordedAfter = (metrics: ReadonlyArray<DevToolsSchema.Metric>, pollMillis = 500) => {
  const snapshots = Array.map(metrics, (metric) => snapshotOf([metric]))
  const latest = Function.pipe(snapshots, Array.last, Option.getOrThrow)
  const view = Function.pipe(latest, toMetricViews, Array.head, Option.getOrThrow)

  const recorded = Array.reduce(snapshots, MetricsHistory.noHistory, (earlier, snapshot, poll) =>
    MetricsHistory.recordSnapshot(earlier, snapshot, at(poll * pollMillis)),
  )

  return {
    view,
    series: Function.pipe(recorded, Record.get(view.key), Option.getOrThrow),
    lastPoll: lastPollAt(recorded),
  }
}

const barsAfter = (metric: DevToolsSchema.Metric, columns: number) => {
  const { view, series } = recordedAfter([metric])

  return distributed(view, series, columns)
}

const valuesAt = (points: ReadonlyArray<{ readonly at: DateTime.Utc; readonly value: number }>) =>
  Array.map(points, (point) => [DateTime.toEpochMillis(point.at), point.value])

describe("trends", () => {
  test("a rate is the change per second between two polls, stamped with the later, skipping polls at the same time", () => {
    expect(
      valuesAt(
        MetricChart.ratesPerSecond([
          { at: at(0), value: 0 },
          { at: at(500), value: 2 },
          { at: at(500), value: 3 },
          { at: at(2500), value: 7 },
        ]),
      ),
    ).toEqual([
      [500, 4],
      [2500, 2],
    ])
  })

  test("a mean per poll covers only the observations made since the poll before, skipping polls that saw none", () => {
    expect(
      valuesAt(
        MetricChart.meansPerPoll([
          { at: at(0), count: 0, sum: 0 },
          { at: at(500), count: 4, sum: 50 },
          { at: at(1000), count: 4, sum: 50 },
          { at: at(1500), count: 6, sum: 90 },
        ]),
      ),
    ).toEqual([
      [500, 12.5],
      [1500, 20],
    ])
  })

  test("a rate or mean that overflows is left out, so one bad poll costs one point", () => {
    expect([
      Array.map(
        MetricChart.ratesPerSecond(Array.map([0, 1, 2, 3, 1e308], (value, poll) => ({ at: at(poll * 250), value }))),
        (point) => point.value,
      ),
      Array.map(
        MetricChart.meansPerPoll(
          Array.map([1, 2, 3, -1.7e308, 1.7e308], (sum, poll) => ({ at: at(poll), count: poll + 1, sum })),
        ),
        (point) => point.value,
      ),
    ]).toEqual([
      [4, 4, 4],
      [1, 1, -1.7e308],
    ])
  })

  test("each kind plots its own trend: rates, values, means per poll and the middle quantile", () => {
    expect(
      Array.map(["requests", "in_flight", "latency", "status", "query"], (id) =>
        Option.map(seriesOf(id), MetricChart.trendOf),
      ),
    ).toEqual([
      Option.some([4, 8]),
      Option.some([1, 3, 2]),
      Option.some([12.5, 20]),
      Option.some([6, 8]),
      Option.some([10, 12]),
    ])
  })

  test("a counter's overall rate weighs each interval by its length, beside its rate over the last interval", () => {
    const rates = MetricChart.counterRates([
      { at: at(0), value: 0 },
      { at: at(500), value: 10 },
      { at: at(4500), value: 30 },
    ])

    expect([
      Option.map(rates.last, (point) => point.value),
      Option.map(rates.overall, (rate) => [rate.perSecond, Duration.toMillis(rate.over)]),
    ]).toEqual([Option.some(5), Option.some([30 / 4.5, 4500])])
  })
})

describe("History", () => {
  test("a counter plots its rate per second, and an axis too narrow for both labels keeps the last poll", () => {
    expect(drawn("requests", { columns: 12, rows: 5 })).toEqual([
      "rate per second, per poll interval",
      "10┤        ╭",
      " 5┤        ╯",
      " 0┤         ",
      "  └─────────",
      "   last poll",
    ])
  })

  test("a gauge plots its value at each poll, its axis spanning from the oldest drawn poll to the last", () => {
    expect(drawn("in_flight", { columns: 20, rows: 6 })).toEqual([
      "value at each poll",
      "3┤                ╭╮",
      "2┤                │╰",
      "1┤                ╯ ",
      "0┤                  ",
      " └──────────────────",
      "       −1s last poll",
    ])
  })

  test("the axis spans the real time between the polls drawn, across an interval change and a skipped poll", () => {
    const stamps = [0, 500, 1000, 2000, 4000, 6000]

    const recorded = Array.reduce(stamps, MetricsHistory.noHistory, (earlier, millis, poll) =>
      MetricsHistory.recordSnapshot(earlier, snapshotOf([MetricsApp.gauge("depth", poll + 1)]), at(millis)),
    )

    const view = viewOf("in_flight")
    const depth = { ...view, id: "depth" }
    const series = Function.pipe(recorded, Record.values, Array.head, Option.getOrThrow)

    expect([
      plotted(depth, series, { columns: 30, rows: 6 }, Option.some(at(6000))).at(-1),
      plotted(depth, series, { columns: 5, rows: 6 }, Option.some(at(6000))).at(-1),
      plotted(depth, series, { columns: 30, rows: 6 }, Option.some(at(8000))).at(-1),
    ]).toEqual(["                 −6s last poll", "  −5s", "                       −8s −2s"])
  })

  test("a summary plots its lowest and highest quantiles, with a legend for its caption", () => {
    expect(drawn("query", { columns: 22, rows: 5 })).toEqual([
      "p50 ─  p99 ─  at each poll",
      "40┤                  ╮",
      "20┤                  ╰",
      " 0┤                   ",
      "  └───────────────────",
      "       −0.5s last poll",
    ])
  })

  test("a series polled with no finite value says so, and a counter polled once waits for its second poll", () => {
    const once = recordedAfter([MetricsApp.counter("requests", 5)])

    expect([
      MetricChart.historyOf(
        recordedAfter([MetricsApp.gauge("ratio", Number.NaN), MetricsApp.gauge("ratio", Number.NaN)]).view,
        recordedAfter([MetricsApp.gauge("ratio", Number.NaN), MetricsApp.gauge("ratio", Number.NaN)]).series,
      ).empty,
      MetricChart.historyOf(once.view, once.series).empty,
    ]).toEqual(["No finite values yet.", "The rate shows from the second poll."])
  })
})

describe("Distribution", () => {
  test("a histogram lists every bucket (lower, upper] with its count since client start, then its rank buckets", () => {
    expect(barsAfter(latency([2, 5], { count: 6, sum: 90 }), 40)).toEqual([
      "observations per bucket since client start (ms)",
      "≤ 10     ███████████████████▍          2",
      "(10, 20] █████████████████████████████ 3",
      "> 20     █████████▋                    1",
      "p50 (10, 20] ms · p95 > 20 ms",
      "p99 > 20 ms",
      "nearest-rank buckets, not values",
      "of 6 observations · since client start",
    ])
  })

  test("a histogram with no observations says so, and counters and gauges have none", () => {
    expect([
      barsAfter(latency([0, 0], { count: 0, sum: 0 }), 40),
      barsAfter(MetricsApp.counter("requests", 3), 40),
      barsAfter(MetricsApp.gauge("depth", 3), 40),
    ]).toEqual([["No observations yet."], ["A counter has no distribution."], ["A gauge has no distribution."]])
  })

  test("a summary lists the quantiles the client reported, n/a for one it has no value for, as client-reported", () => {
    expect(
      barsAfter(
        MetricsApp.summary("query", [
          [0.5, 12],
          [0.99, undefined],
        ]),
        30,
      ),
    ).toEqual([
      "quantiles at the last poll",
      "p50 ██████████████████████  12",
      "p99                        n/a",
      "client-reported quantiles",
      "over the client's own window",
      "its size is not reported",
    ])
  })

  test("a frequency lists its values most frequent first", () => {
    expect(barsAfter(MetricsApp.frequency("status", { "200": 6, "500": 2, "404": 3 }), 20)).toEqual([
      "occurrences per value since client start",
      "200 ██████████████ 6",
      "404 ███████        3",
      "500 ████▋          2",
    ])
  })

  test("a window centres on its anchor, scrolls by an offset, and stays within the lines", () => {
    const window = { anchor: 8, size: 4, total: 11 }

    expect([
      MetricChart.scrolledStart({ ...window, offset: 0 }),
      MetricChart.scrolledStart({ ...window, offset: 2 }),
      MetricChart.scrolledStart({ ...window, offset: -20 }),
      MetricChart.clampedOffset({ ...window, offset: 5 }),
      MetricChart.clampedOffset({ ...window, offset: -20 }),
      MetricChart.scrolledStart({ anchor: 0, size: 4, total: 3, offset: 0 }),
    ]).toEqual([7, 7, 0, 0, -7, 0])
  })
})

const narrowestPanelColumns = ChartsSplit.$match(chartsSplit({ columns: 80, rows: 19 }), {
  Beside: (beside) => beside.details.columns - 2,
  Stacked: (stacked) => stacked.distribution.columns - 2,
})

describe("the static prose of the Charts details", () => {
  test("every note segment and message fits the narrowest details panel at 80 columns whole", () => {
    const histogram = recordedAfter([latency([2, 5], { count: 6, sum: 90 })])

    const noted = MetricChart.Distribution.$match(MetricChart.distributionOf(histogram.view, histogram.series), {
      None: () => [],
      Waiting: () => [],
      Bars: (bars) => Array.flatten(Array.headNonEmpty(bars.forms).notes),
    })

    const texts = [
      ...MetricChart.summaryNote,
      ...noted,
      "A counter has no distribution.",
      "A gauge has no distribution.",
      "No observations between polls yet.",
      "The rate shows from the second poll.",
      "History needs more rows.",
    ]

    expect([narrowestPanelColumns, Array.filter(texts, (text) => text.length > narrowestPanelColumns)]).toEqual([
      38,
      [],
    ])
  })
})

describe("meanWithinRange", () => {
  test("reads the mean of finite samples without overflow, within their range", () => {
    const extremes = [Number.MAX_VALUE, 1e308, 1e30, 0.1, 5e-324, 0]

    const samples = [
      ...Array.flatMap(extremes, (value) => Array.map([2, 3, 7, 120], (count) => Array.replicate(value, count))),
      ...Array.flatMap(extremes, (value) => [
        [value, -value],
        [-value, value, value],
        [value, 1, -3.5],
      ]),
      [1e308, 1e308, -1e308, 1e-300],
    ]

    const outside = Array.filter(samples, (values) =>
      Array.match(values, {
        onEmpty: () => true,
        onNonEmpty: (some) => {
          const mean = MetricChart.meanWithinRange(some)

          return !(Number.isFinite(mean) && mean >= Math.min(...some) && mean <= Math.max(...some))
        },
      }),
    )

    expect([MetricChart.meanWithinRange([1e308, 1e308]), MetricChart.meanWithinRange([2, 4, 9]), outside]).toEqual([
      1e308,
      5,
      [],
    ])
  })
})
