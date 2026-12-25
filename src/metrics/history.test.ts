import { expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as DevToolsSchema from "effect/devtools/DevToolsSchema"

import * as MetricsApp from "@efftui/testing/metrics-app.ts"

import * as MetricsHistory from "./history.ts"
import { seriesKey } from "./metric-view.ts"

const at = (millis: number) => DateTime.makeUnsafe(millis)

const snapshot = (...metrics: ReadonlyArray<DevToolsSchema.Metric>) => DevToolsSchema.MetricsSnapshot.make({ metrics })

const polled = (polls: ReadonlyArray<readonly [millis: number, snapshot: DevToolsSchema.MetricsSnapshot]>) =>
  Array.reduce(polls, MetricsHistory.noHistory, (history, [millis, next]) =>
    MetricsHistory.recordSnapshot(history, next, at(millis)),
  )

const millisOf = (sample: { readonly at: DateTime.Utc }) => DateTime.toEpochMillis(sample.at)

type Points = ReadonlyArray<ReadonlyArray<unknown>>

type Plot = Points | Readonly<Record<string, Points>>

const plotted = (series: MetricsHistory.SeriesHistory): Plot =>
  MetricsHistory.SeriesHistory.match(series, {
    Counter: (counter) => Array.map(counter.samples, (sample) => [millisOf(sample), sample.value]),
    Gauge: (gauge) => Array.map(gauge.samples, (sample) => [millisOf(sample), sample.value]),
    Histogram: (distribution) => ({
      buckets: Array.map(distribution.buckets, (bucket) => [Option.getOrNull(bucket.upper), bucket.count]),
      samples: Array.map(distribution.samples, (sample) => [millisOf(sample), sample.count, sample.sum]),
    }),
    Frequency: (frequency) => ({
      occurrences: Array.map(frequency.occurrences, (occurrence) => [occurrence.label, occurrence.count]),
      samples: Array.map(frequency.samples, (sample) => [millisOf(sample), sample.value]),
    }),
    Summary: (summary) =>
      Array.map(summary.samples, (sample) => [
        millisOf(sample),
        Array.map(sample.quantiles, (reported) => [reported.quantile, Option.getOrNull(reported.value)]),
      ]),
  })

const seriesOf = (history: MetricsHistory.MetricHistory, metric: DevToolsSchema.Metric) =>
  Function.pipe(history, Record.get(seriesKey(metric)), Option.map(plotted))

const histogram = (
  id: string,
  buckets: ReadonlyArray<readonly [number, number]>,
  observed: { readonly count: number; readonly sum: number },
): DevToolsSchema.Metric => ({
  id,
  type: "Histogram",
  description: undefined,
  attributes: undefined,
  state: { buckets, count: observed.count, min: 0, max: 0, sum: observed.sum },
})

test("each poll adds a counter's cumulative count and a gauge's value, stamped with the poll time", () => {
  const history = polled([
    [0, snapshot(MetricsApp.counter("requests", 1), MetricsApp.gauge("in_flight", 3))],
    [500, snapshot(MetricsApp.counter("requests", 4), MetricsApp.gauge("in_flight", 1))],
    [1000, snapshot(MetricsApp.counter("requests", 9), MetricsApp.gauge("in_flight", 2n))],
  ])

  expect([
    seriesOf(history, MetricsApp.counter("requests", 0)),
    seriesOf(history, MetricsApp.gauge("in_flight", 0)),
  ]).toEqual([
    Option.some([
      [0, 1],
      [500, 4],
      [1000, 9],
    ]),
    Option.some([
      [0, 3],
      [500, 1],
      [1000, 2],
    ]),
  ])
})

test("a histogram keeps its count and sum per poll and only its latest buckets, each with its own count", () => {
  const history = polled([
    [
      0,
      snapshot(
        histogram(
          "latency",
          [
            [10, 1],
            [20, 1],
          ],
          { count: 1, sum: 5 },
        ),
      ),
    ],
    [
      500,
      snapshot(
        histogram(
          "latency",
          [
            [10, 2],
            [20, 4],
          ],
          { count: 5, sum: 65 },
        ),
      ),
    ],
  ])

  expect(seriesOf(history, histogram("latency", [], { count: 0, sum: 0 }))).toEqual(
    Option.some({
      buckets: [
        [10, 2],
        [20, 2],
        [null, 1],
      ],
      samples: [
        [0, 1, 5],
        [500, 5, 65],
      ],
    }),
  )
})

test("a frequency keeps its latest occurrences, most frequent first, and its total per poll", () => {
  const history = polled([
    [0, snapshot(MetricsApp.frequency("status", { "200": 3, "500": 1 }))],
    [250, snapshot(MetricsApp.frequency("status", { "200": 4, "404": 0, "500": 6 }))],
  ])

  expect(seriesOf(history, MetricsApp.frequency("status", {}))).toEqual(
    Option.some({
      occurrences: [
        ["500", 6],
        ["200", 4],
        ["404", 0],
      ],
      samples: [
        [0, 4],
        [250, 10],
      ],
    }),
  )
})

test("a summary keeps its quantile values per poll, with none for a quantile not yet observed", () => {
  const history = polled([
    [
      0,
      snapshot(
        MetricsApp.summary("query", [
          [0.5, undefined],
          [0.99, undefined],
        ]),
      ),
    ],
    [
      500,
      snapshot(
        MetricsApp.summary("query", [
          [0.5, 12],
          [0.99, 40],
        ]),
      ),
    ],
  ])

  expect(seriesOf(history, MetricsApp.summary("query", []))).toEqual(
    Option.some([
      [
        0,
        [
          [0.5, null],
          [0.99, null],
        ],
      ],
      [
        500,
        [
          [0.5, 12],
          [0.99, 40],
        ],
      ],
    ]),
  )
})

test("a poll whose counter or gauge value is not finite adds no sample", () => {
  const history = polled([
    [0, snapshot(MetricsApp.gauge("ratio", 1), MetricsApp.counter("huge", 10n ** 400n))],
    [500, snapshot(MetricsApp.gauge("ratio", Number.NaN), MetricsApp.counter("huge", 10n ** 400n))],
    [1000, snapshot(MetricsApp.gauge("ratio", 3), MetricsApp.counter("huge", 10n ** 400n))],
  ])

  expect([seriesOf(history, MetricsApp.gauge("ratio", 0)), seriesOf(history, MetricsApp.counter("huge", 0))]).toEqual([
    Option.some([
      [0, 1],
      [1000, 3],
    ]),
    Option.some([]),
  ])
})

test("a histogram sum that is not finite adds no sample, and a quantile value that is not finite has none", () => {
  const history = polled([
    [0, snapshot(histogram("latency", [[10, 1]], { count: 1, sum: 4 }), MetricsApp.summary("query", [[0.5, 12]]))],
    [
      500,
      snapshot(
        histogram("latency", [[10, 2]], { count: 2, sum: Infinity }),
        MetricsApp.summary("query", [
          [0.5, Number.NaN],
          [0.99, -Infinity],
        ]),
      ),
    ],
  ])

  expect([
    seriesOf(history, histogram("latency", [], { count: 0, sum: 0 })),
    seriesOf(history, MetricsApp.summary("query", [])),
  ]).toEqual([
    Option.some({
      buckets: [
        [10, 2],
        [null, 0],
      ],
      samples: [[0, 1, 4]],
    }),
    Option.some([
      [0, [[0.5, 12]]],
      [
        500,
        [
          [0.5, null],
          [0.99, null],
        ],
      ],
    ]),
  ])
})

test(`each series keeps its last ${MetricsHistory.SamplesPerSeries} samples, dropping the oldest`, () => {
  const history = polled(
    Array.makeBy(
      MetricsHistory.SamplesPerSeries + 1,
      (poll) => [poll * 500, snapshot(MetricsApp.counter("requests", poll))] as const,
    ),
  )

  const samples = Record.get(history, seriesKey(MetricsApp.counter("requests", 0))).pipe(
    Option.filter(MetricsHistory.SeriesHistory.guards.Counter),
    Option.match({
      onNone: () => [],
      onSome: (series) => Array.map(series.samples, (sample) => [millisOf(sample), sample.value]),
    }),
  )

  expect([samples.length, Array.head(samples), Array.last(samples)]).toEqual([
    120,
    Option.some([500, 1]),
    Option.some([60_000, 120]),
  ])
})

test("a series the latest snapshot leaves out is forgotten, and comes back with no earlier samples", () => {
  const history = polled([
    [0, snapshot(MetricsApp.counter("requests", 1), MetricsApp.counter("retries", 1))],
    [500, snapshot(MetricsApp.counter("requests", 2))],
    [1000, snapshot(MetricsApp.counter("requests", 3), MetricsApp.counter("retries", 5))],
  ])

  expect([
    seriesOf(history, MetricsApp.counter("requests", 0)),
    seriesOf(history, MetricsApp.counter("retries", 0)),
  ]).toEqual([
    Option.some([
      [0, 1],
      [500, 2],
      [1000, 3],
    ]),
    Option.some([[1000, 5]]),
  ])
})

test("of two identical series in one snapshot the first is recorded", () => {
  const history = polled([[0, snapshot(MetricsApp.counter("requests", 1), MetricsApp.counter("requests", 7))]])

  expect([Record.size(history), seriesOf(history, MetricsApp.counter("requests", 0))]).toEqual([
    1,
    Option.some([[0, 1]]),
  ])
})
