import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as DevToolsSchema from "effect/devtools/DevToolsSchema"

import { rowText } from "@efftui/metrics/Run.ts"
import { noHistory, recordSnapshot } from "@efftui/metrics/history.ts"
import type { MetricHistory, SeriesHistory } from "@efftui/metrics/history.ts"
import { toMetricViews } from "@efftui/metrics/metric-view.ts"
import type { MetricView } from "@efftui/metrics/metric-view.ts"
import { wrapSegments } from "@efftui/metrics/text.ts"
import { counter, frequency, gauge, observedHistogram, summary } from "@efftui/testing/metrics-app.ts"
import { chartsSplit, ChartsSplit } from "@efftui/ui/layout-budget.ts"

import {
  clampedOffset,
  counterRates,
  Distribution,
  distributionLines,
  distributionOf,
  historyOf,
  meansPerPoll,
  meanWithinRange,
  plotHistory,
  ratesPerSecond,
  scrolledStart,
  summaryNote,
  trendOf,
} from "./MetricChart.ts"

const latency = (
  [atMost10, atMost20]: readonly [number, number],
  observed: { readonly count: number; readonly sum: number },
) =>
  observedHistogram(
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
    counter("requests", 0),
    gauge("in_flight", 1),
    latency([0, 0], { count: 0, sum: 0 }),
    frequency("status", { "200": 1 }),
    summary("query", [
      [0.5, undefined],
      [0.99, undefined],
    ]),
  ],
  [
    counter("requests", 2),
    gauge("in_flight", 3),
    latency([2, 3], { count: 4, sum: 50 }),
    frequency("status", { "200": 3, "500": 1 }),
    summary("query", [
      [0.5, 10],
      [0.99, 30],
    ]),
  ],
  [
    counter("requests", 6),
    gauge("in_flight", 2),
    latency([2, 5], { count: 6, sum: 90 }),
    frequency("status", { "200": 6, "500": 2 }),
    summary("query", [
      [0.5, 12],
      [0.99, 20],
    ]),
  ],
]

const latestPoll = Option.getOrThrow(Array.last(polls))

const snapshotOf = (metrics: ReadonlyArray<DevToolsSchema.Metric>) => DevToolsSchema.MetricsSnapshot.make({ metrics })

const history: MetricHistory = Array.reduce(polls, noHistory, (recorded, metrics, poll) =>
  recordSnapshot(recorded, snapshotOf(metrics), DateTime.makeUnsafe(poll * 500)),
)

const viewOf = (id: string): MetricView =>
  Option.getOrThrow(Array.findFirst(toMetricViews(snapshotOf(latestPoll)), (view) => view.id === id))

const seriesOf = (id: string) => Record.get(history, viewOf(id).key)

const lastPollAt = (recorded: MetricHistory) =>
  Array.reduce(Record.values(recorded), Option.none<DateTime.Utc>(), (latest, series) =>
    Array.last(samplesOf(series)).pipe(
      Option.map((sample) => sample.at),
      Option.orElse(() => latest),
    ),
  )

const samplesOf = (series: SeriesHistory): ReadonlyArray<{ readonly at: DateTime.Utc }> => series.samples

const plotted = (
  view: MetricView,
  series: SeriesHistory,
  columns: number,
  rows: number,
  lastPoll = Option.none<DateTime.Utc>(),
) => {
  const seriesHistory = historyOf(view, series)

  return [
    rowText(seriesHistory.caption),
    ...Array.map(plotHistory(seriesHistory, { columns, rows }, lastPoll).rows, rowText),
  ]
}

const distributed = (view: MetricView, series: SeriesHistory, columns: number) =>
  Distribution.$match(distributionOf(view, series), {
    None: ({ text }) => [text],
    Waiting: ({ text }) => [text],
    Bars: (bars) => [bars.caption, ...Array.map(distributionLines(bars, columns, wrapSegments), rowText)],
  })

const drawn = (id: string, columns: number, rows: number) =>
  plotted(viewOf(id), Option.getOrThrow(seriesOf(id)), columns, rows, lastPollAt(history))

const at = (millis: number) => DateTime.makeUnsafe(millis)

const recordedAfter = (metrics: ReadonlyArray<DevToolsSchema.Metric>, pollMillis = 500) => {
  const snapshots = Array.map(metrics, (metric) => snapshotOf([metric]))
  const latest = Option.getOrThrow(Array.last(snapshots))
  const view = Option.getOrThrow(Array.head(toMetricViews(latest)))

  const recorded = Array.reduce(snapshots, noHistory, (earlier, snapshot, poll) =>
    recordSnapshot(earlier, snapshot, at(poll * pollMillis)),
  )

  return { view, series: Option.getOrThrow(Record.get(recorded, view.key)), lastPoll: lastPollAt(recorded) }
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
        ratesPerSecond([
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
        meansPerPoll([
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
        ratesPerSecond(Array.map([0, 1, 2, 3, 1e308], (value, poll) => ({ at: at(poll * 250), value }))),
        (point) => point.value,
      ),
      Array.map(
        meansPerPoll(Array.map([1, 2, 3, -1.7e308, 1.7e308], (sum, poll) => ({ at: at(poll), count: poll + 1, sum }))),
        (point) => point.value,
      ),
    ]).toEqual([
      [4, 4, 4],
      [1, 1, -1.7e308],
    ])
  })

  test("each kind plots its own trend: rates, values, means per poll and the middle quantile", () => {
    expect(
      Array.map(["requests", "in_flight", "latency", "status", "query"], (id) => Option.map(seriesOf(id), trendOf)),
    ).toEqual([
      Option.some([4, 8]),
      Option.some([1, 3, 2]),
      Option.some([12.5, 20]),
      Option.some([6, 8]),
      Option.some([10, 12]),
    ])
  })

  test("a counter's overall rate weighs each interval by its length, beside its rate over the last interval", () => {
    const rates = counterRates([
      { at: at(0), value: 0 },
      { at: at(500), value: 10 },
      { at: at(4500), value: 30 },
    ])

    expect([
      Option.map(rates.last, (point) => point.value),
      Option.map(rates.overall, ({ perSecond, over }) => [perSecond, Duration.toMillis(over)]),
    ]).toEqual([Option.some(5), Option.some([30 / 4.5, 4500])])
  })
})

describe("History", () => {
  test("a counter plots its rate per second, and an axis too narrow for both labels keeps the last poll", () => {
    expect(drawn("requests", 12, 5)).toEqual([
      "rate per second, per poll interval",
      "10┤        ╭",
      " 5┤        ╯",
      " 0┤         ",
      "  └─────────",
      "   last poll",
    ])
  })

  test("a gauge plots its value at each poll, its axis spanning from the oldest drawn poll to the last", () => {
    expect(drawn("in_flight", 20, 6)).toEqual([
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

    const recorded = Array.reduce(stamps, noHistory, (earlier, millis, poll) =>
      recordSnapshot(earlier, snapshotOf([gauge("depth", poll + 1)]), at(millis)),
    )

    const view = viewOf("in_flight")
    const depth = { ...view, id: "depth" }
    const series = Option.getOrThrow(Array.head(Record.values(recorded)))

    expect([
      plotted(depth, series, 30, 6, Option.some(at(6000))).at(-1),
      plotted(depth, series, 5, 6, Option.some(at(6000))).at(-1),
      plotted(depth, series, 30, 6, Option.some(at(8000))).at(-1),
    ]).toEqual(["                 −6s last poll", "  −5s", "                       −8s −2s"])
  })

  test("a summary plots its lowest and highest quantiles, with a legend for its caption", () => {
    expect(drawn("query", 22, 5)).toEqual([
      "p50 ─  p99 ─  at each poll",
      "40┤                  ╮",
      "20┤                  ╰",
      " 0┤                   ",
      "  └───────────────────",
      "       −0.5s last poll",
    ])
  })

  test("a series polled with no finite value says so, and a counter polled once waits for its second poll", () => {
    const once = recordedAfter([counter("requests", 5)])

    expect([
      historyOf(
        recordedAfter([gauge("ratio", Number.NaN), gauge("ratio", Number.NaN)]).view,
        recordedAfter([gauge("ratio", Number.NaN), gauge("ratio", Number.NaN)]).series,
      ).empty,
      historyOf(once.view, once.series).empty,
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
      barsAfter(counter("requests", 3), 40),
      barsAfter(gauge("depth", 3), 40),
    ]).toEqual([["No observations yet."], ["A counter has no distribution."], ["A gauge has no distribution."]])
  })

  test("a summary lists the quantiles the client reported, n/a for one it has no value for, as client-reported", () => {
    expect(
      barsAfter(
        summary("query", [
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
    expect(barsAfter(frequency("status", { "200": 6, "500": 2, "404": 3 }), 20)).toEqual([
      "occurrences per value since client start",
      "200 ██████████████ 6",
      "404 ███████        3",
      "500 ████▋          2",
    ])
  })

  test("a window centres on its anchor, scrolls by an offset, and stays within the lines", () => {
    const window = { anchor: 8, size: 4, total: 11 }

    expect([
      scrolledStart({ ...window, offset: 0 }),
      scrolledStart({ ...window, offset: 2 }),
      scrolledStart({ ...window, offset: -20 }),
      clampedOffset({ ...window, offset: 5 }),
      clampedOffset({ ...window, offset: -20 }),
      scrolledStart({ anchor: 0, size: 4, total: 3, offset: 0 }),
    ]).toEqual([7, 7, 0, 0, -7, 0])
  })
})

const narrowestPanelColumns = ChartsSplit.$match(chartsSplit({ columns: 80, rows: 19 }), {
  Beside: ({ details }) => details.columns - 2,
  Stacked: ({ distribution }) => distribution.columns - 2,
})

describe("the static prose of the Charts details", () => {
  test("every note segment and message fits the narrowest details panel at 80 columns whole", () => {
    const histogram = recordedAfter([latency([2, 5], { count: 6, sum: 90 })])

    const noted = Distribution.$match(distributionOf(histogram.view, histogram.series), {
      None: () => [],
      Waiting: () => [],
      Bars: ({ forms }) => Array.flatten(Array.headNonEmpty(forms).notes),
    })

    const texts = [
      ...summaryNote,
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
          const mean = meanWithinRange(some)

          return !(Number.isFinite(mean) && mean >= Math.min(...some) && mean <= Math.max(...some))
        },
      }),
    )

    expect([meanWithinRange([1e308, 1e308]), meanWithinRange([2, 4, 9]), outside]).toEqual([1e308, 5, []])
  })
})
