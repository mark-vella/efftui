import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as Struct from "effect/Struct"
import * as DevToolsSchema from "effect/devtools/DevToolsSchema"

import { counter } from "@efftui/testing/metrics-app.ts"

import * as MetricView from "./metric-view.ts"

const isInBucket = MetricView.RankBucket.$is("InBucket")

const decodeWireLine = Function.flow(
  Schema.decodeUnknownResult(DevToolsSchema.MetricsSnapshot.pipe(Schema.toCodecJson, Schema.fromJsonString)),
  Result.getOrThrow,
)

const viewsOf = Function.flow(
  decodeWireLine,
  MetricView.toMetricViews,
  Array.map((view) => Struct.omit(view, ["key"])),
)

const onlyViewOf = (line: string) => {
  const [view, ...rest] = viewsOf(line)

  expect(rest).toEqual([])

  return view
}

const shownDetails = (view: ReturnType<typeof onlyViewOf>) =>
  Array.map(view?.details ?? [], (detail) => ({ label: detail.label, value: detail.value }))

const snapshotLine = (...metrics: ReadonlyArray<string>) =>
  `{"_tag":"MetricsSnapshot","metrics":[${Array.join(metrics, ",")}]}`

const meanOf = (unit: string, observed: { readonly sum: number; readonly count: number }) =>
  onlyViewOf(
    snapshotLine(
      `{"id":"latency","type":"Histogram","description":null,"attributes":{"unit":"${unit}"},"state":{"buckets":[[1000,${observed.count}]],"count":${observed.count},"min":0,"max":900,"sum":${observed.sum}}}`,
    ),
  )

describe("seriesKey", () => {
  test("a series is keyed by the JSON of its type, id, description and attributes sorted by name", () => {
    expect([
      MetricView.seriesKey(counter("requests", 0)),
      MetricView.seriesKey(
        counter('re"quests', 1n, { route: "/a b", "10": "x", "2": "y" }, { description: "Served\n" }),
      ),
    ]).toEqual([
      '["Counter","requests",null,[]]',
      String.raw`["Counter","re\"quests","Served\n",[["10","x"],["2","y"],["route","/a b"]]]`,
    ])
  })
})

describe("toMetricViews", () => {
  test("a counter reads its count with the unit attribute, and keeps its other attributes as tags", () => {
    const view = onlyViewOf(
      snapshotLine(
        `{"id":"http.requests","type":"Counter","description":"Requests served","attributes":{"unit":"req","route":"/orders"},"state":{"count":1234,"incremental":true}}`,
      ),
    )

    expect(view).toEqual({
      id: "http.requests",
      type: "Counter",
      description: Option.some("Requests served"),
      unit: Option.some("req"),
      tags: [{ label: "route", value: "/orders" }],
      headline: "1,234 req",
      compactHeadline: "1,234 req",
      details: [],
      observations: Option.none(),
      buckets: [],
    })
  })

  test("gauges read two decimals or three significant digits, whichever keeps more, including bigint values, and compactly in scientific notation from a quadrillion", () => {
    const views = viewsOf(
      snapshotLine(
        `{"id":"pool.ratio","type":"Gauge","description":null,"attributes":null,"state":{"value":0.33333}}`,
        `{"id":"lag.seconds","type":"Gauge","description":null,"attributes":null,"state":{"value":0.004}}`,
        `{"id":"cpu.load","type":"Gauge","description":null,"attributes":null,"state":{"value":1234.567}}`,
        `{"id":"heap.bytes","type":"Gauge","description":null,"attributes":null,"state":{"value":"9007199254740993"}}`,
      ),
    )

    expect(views).toEqual([
      {
        id: "cpu.load",
        type: "Gauge",
        description: Option.none(),
        unit: Option.none(),
        tags: [],
        headline: "1,234.57",
        compactHeadline: "1,234.57",
        details: [],
        observations: Option.none(),
        buckets: [],
      },
      {
        id: "heap.bytes",
        type: "Gauge",
        description: Option.none(),
        unit: Option.none(),
        tags: [],
        headline: "9,007,199,254,740,993",
        compactHeadline: "9.01E15",
        details: [],
        observations: Option.none(),
        buckets: [],
      },
      {
        id: "lag.seconds",
        type: "Gauge",
        description: Option.none(),
        unit: Option.none(),
        tags: [],
        headline: "0.004",
        compactHeadline: "0.004",
        details: [],
        observations: Option.none(),
        buckets: [],
      },
      {
        id: "pool.ratio",
        type: "Gauge",
        description: Option.none(),
        unit: Option.none(),
        tags: [],
        headline: "0.333",
        compactHeadline: "0.333",
        details: [],
        observations: Option.none(),
        buckets: [],
      },
    ])
  })

  test("a histogram's mean keeps two decimals and three significant digits, so its width holds steady between polls", () => {
    expect(
      Array.map(
        [
          meanOf("ms", { sum: 834, count: 3 }),
          meanOf("ms", { sum: 837.9, count: 3 }),
          meanOf("ms", { sum: 835, count: 3 }),
          meanOf("ms", { sum: 9, count: 3 }),
          meanOf("ms", { sum: 3700.5, count: 3 }),
          meanOf("s", { sum: 0.0037, count: 3 }),
          meanOf("ms", { sum: 4_500_000_000, count: 3 }),
        ],
        (view) => [view?.headline, view?.compactHeadline],
      ),
    ).toEqual([
      ["278.00 ms (mean)", "278.00 ms (mean)"],
      ["279.30 ms (mean)", "279.30 ms (mean)"],
      ["278.33 ms (mean)", "278.33 ms (mean)"],
      ["3.00 ms (mean)", "3.00 ms (mean)"],
      ["1,233.50 ms (mean)", "1.23K ms (mean)"],
      ["0.00123 s (mean)", "0.00123 s (mean)"],
      ["1,500,000,000.00 ms (mean)", "1.5B ms (mean)"],
    ])
  })

  test("a histogram reads its exact mean, its observations, and per-bucket counts from cumulative buckets", () => {
    const view = onlyViewOf(
      snapshotLine(
        `{"id":"latency","type":"Histogram","description":null,"attributes":{"unit":"ms"},"state":{"buckets":[[10,1],[50,3],[100,3]],"count":4,"min":5,"max":180,"sum":290}}`,
      ),
    )

    expect(view?.headline).toBe("72.50 ms (mean)")
    expect(shownDetails(view)).toEqual([
      { label: "Count", value: "4" },
      { label: "Sum", value: "290 ms" },
      { label: "Min", value: "5 ms" },
      { label: "Max", value: "180 ms" },
      { label: "≤ 10 ms", value: "1" },
      { label: "(10, 50] ms", value: "2" },
      { label: "(50, 100] ms", value: "0" },
      { label: "> 100 ms", value: "1" },
    ])
    expect([view?.observations, Array.map(view?.buckets ?? [], (bucket) => bucket.count)]).toEqual([
      Option.some({ count: 4, sum: 290, min: 5, max: 180 }),
      [1, 2, 0, 1],
    ])
  })

  test("a histogram whose last boundary is infinite gets no extra overflow bucket", () => {
    const view = onlyViewOf(
      snapshotLine(
        `{"id":"demo.latency","type":"Histogram","description":"Request latency","attributes":{"unit":"ms"},"state":{"buckets":[[25,0],[50,2],["Infinity",3]],"count":3,"min":30,"max":61,"sum":131}}`,
      ),
    )

    expect(view?.headline).toBe("43.67 ms (mean)")
    expect(Array.drop(shownDetails(view), 4)).toEqual([
      { label: "≤ 25 ms", value: "0" },
      { label: "(25, 50] ms", value: "2" },
      { label: "> 50 ms", value: "1" },
    ])
  })

  test("a histogram bound that is not finite leaves the buckets beside it unbounded on that side", () => {
    const view = onlyViewOf(
      snapshotLine(
        `{"id":"latency","type":"Histogram","description":null,"attributes":null,"state":{"buckets":[[10,1],["NaN",2],[50,3]],"count":3,"min":5,"max":40,"sum":60}}`,
      ),
    )

    expect(Array.drop(shownDetails(view), 4)).toEqual([
      { label: "≤ 10", value: "1" },
      { label: "> 10", value: "1" },
      { label: "≤ 50", value: "1" },
      { label: "> 50", value: "0" },
    ])
  })

  test("a histogram bucket with no finite bound reads as open at both ends", () => {
    const view = onlyViewOf(
      snapshotLine(
        `{"id":"latency","type":"Histogram","description":null,"attributes":{"unit":"ms"},"state":{"buckets":[["Infinity",3]],"count":3,"min":5,"max":40,"sum":60}}`,
      ),
    )

    expect(Array.drop(shownDetails(view), 4)).toEqual([{ label: "(-∞, ∞) ms", value: "3" }])
  })

  test("a histogram without observations reads n/a for its mean, min and max", () => {
    const view = onlyViewOf(
      snapshotLine(
        `{"id":"latency","type":"Histogram","description":null,"attributes":null,"state":{"buckets":[[10,0]],"count":0,"min":1.7976931348623157e+308,"max":-1.7976931348623157e+308,"sum":0}}`,
      ),
    )

    expect(view?.headline).toBe("n/a (mean)")
    expect(shownDetails(view)).toEqual([
      { label: "Count", value: "0" },
      { label: "Sum", value: "0" },
      { label: "Min", value: "n/a" },
      { label: "Max", value: "n/a" },
      { label: "≤ 10", value: "0" },
      { label: "> 10", value: "0" },
    ])
  })

  test("a frequency reads its total and lists occurrences sorted by key", () => {
    const view = onlyViewOf(
      snapshotLine(
        `{"id":"errors","type":"Frequency","description":null,"attributes":{"service":"api"},"state":{"occurrences":[["timeout",2],["refused",1],["reset",0]]}}`,
      ),
    )

    expect(view?.tags).toEqual([{ label: "service", value: "api" }])
    expect(view?.headline).toBe("3")
    expect(shownDetails(view)).toEqual([
      { label: "refused", value: "1" },
      { label: "reset", value: "0" },
      { label: "timeout", value: "2" },
    ])
  })

  test("a summary reads its middle quantile, then lists quantiles and observations in the time_unit", () => {
    const view = onlyViewOf(
      snapshotLine(
        `{"id":"rpc","type":"Summary","description":null,"attributes":{"time_unit":"ms"},"state":{"quantiles":[[0.5,12.345],[0.9,40],[0.99,null]],"count":10,"min":1,"max":99,"sum":250}}`,
      ),
    )

    expect(view?.unit).toEqual(Option.some("ms"))
    expect(view?.tags).toEqual([])
    expect(view?.headline).toBe("40 ms (p90)")
    expect(shownDetails(view)).toEqual([
      { label: "p50", value: "12.35 ms" },
      { label: "p90", value: "40 ms" },
      { label: "p99", value: "n/a" },
      { label: "Count", value: "10" },
      { label: "Sum", value: "250 ms" },
      { label: "Min", value: "1 ms" },
      { label: "Max", value: "99 ms" },
    ])
  })

  test("each detail also reads compact, so that a value too wide for its row still reads whole", () => {
    const view = onlyViewOf(
      snapshotLine(
        `{"id":"rpc","type":"Summary","description":null,"attributes":{"unit":"ms"},"state":{"quantiles":[[0.5,1e30]],"count":2,"min":1e308,"max":1e308,"sum":1.5e300}}`,
      ),
    )

    expect(Array.map(view?.details ?? [], (detail) => detail.compactValue)).toEqual([
      "1E30 ms",
      "2",
      "1.5E300 ms",
      "1E308 ms",
      "1E308 ms",
    ])
  })

  test("a summary without quantiles reads n/a", () => {
    const view = onlyViewOf(
      snapshotLine(
        `{"id":"rpc","type":"Summary","description":null,"attributes":null,"state":{"quantiles":[],"count":0,"min":0,"max":0,"sum":0}}`,
      ),
    )

    expect(view?.headline).toBe("n/a")
  })

  test("views are sorted by id, keep series that differ in description or attributes, and drop repeated series", () => {
    const views = MetricView.toMetricViews(
      decodeWireLine(
        snapshotLine(
          `{"id":"b","type":"Counter","description":null,"attributes":null,"state":{"count":1,"incremental":false}}`,
          `{"id":"a","type":"Counter","description":null,"attributes":{"route":"/y"},"state":{"count":2,"incremental":false}}`,
          `{"id":"a","type":"Counter","description":null,"attributes":{"route":"/x"},"state":{"count":3,"incremental":false}}`,
          `{"id":"a","type":"Counter","description":null,"attributes":{"route":"/x"},"state":{"count":4,"incremental":false}}`,
          `{"id":"jobs","type":"Counter","description":"Jobs queued","attributes":null,"state":{"count":2,"incremental":false}}`,
          `{"id":"jobs","type":"Counter","description":"Jobs done","attributes":null,"state":{"count":5,"incremental":false}}`,
        ),
      ),
    )

    expect(
      Array.map(
        views,
        (view: MetricView.MetricView) =>
          `${view.id}${Function.pipe(
            view.tags,
            Array.map((tag) => ` ${tag.label}=${tag.value}`),
            Array.join(""),
          )} ${view.headline}`,
      ),
    ).toEqual(["a route=/x 3", "a route=/y 2", "b 1", "jobs 5", "jobs 2"])
    expect(Array.map(views, (view) => Option.getOrNull(view.description))).toEqual([
      null,
      null,
      null,
      "Jobs done",
      "Jobs queued",
    ])
    expect(
      Function.pipe(
        views,
        Array.map((view) => view.key),
        Array.dedupe,
      ).length,
    ).toBe(5)
  })
})

const together = (values: ReadonlyArray<number>) => Array.map(values, MetricView.compactFormatFor(values))

describe("compact numbers", () => {
  test("a value reads plainly below a million, in K to T up to a quadrillion, and in scientific notation beyond", () => {
    expect(
      Array.map(
        [0, 999.5, 1_500_000, 999_999_999_999_999, 1.7e308, 5e-5, 9.9999e-5, Number.NaN, Infinity],
        MetricView.formatCompactNumber,
      ),
    ).toEqual(["0", "999.5", "1.5M", "1E15", "1.7E308", "5E-5", "0.0001", "NaN", "∞"])
  })

  test("values formatted together all take the notation of the largest", () => {
    expect([
      together([0, 500_000, 1_000_000, 1_500_000]),
      together([0, 5e14, 1e15]),
      together([0, 5e-5, 1e-4]),
    ]).toEqual([
      ["0", "500K", "1M", "1.5M"],
      ["0", "5E14", "1E15"],
      ["0", "0.00005", "0.0001"],
    ])
  })
})

const bucketsOfCounts = (
  bounds: ReadonlyArray<number>,
  counts: ReadonlyArray<number>,
): ReadonlyArray<MetricView.Bucket> =>
  Array.map(counts, (count, index) => ({
    lower: Array.get(bounds, index - 1),
    upper: Array.get(bounds, index),
    count,
  }))

const rankText = MetricView.RankBucket.$match({
  NoObservations: (noObservations) => `${noObservations.quantile} n/a`,
  InBucket: (inBucket) => `${inBucket.quantile} ${MetricView.bucketLabel(inBucket.bucket)} of ${inBucket.observations}`,
})

describe("rankBucket", () => {
  test("names the bucket that holds the nearest rank, never a value inside it", () => {
    const latency = bucketsOfCounts([10, 25, 50, 100, 250, 500], [96, 216, 476, 343, 153, 0, 0])

    expect(Array.map([0.5, 0.95, 0.99], (quantile) => rankText(MetricView.rankBucket(latency, quantile)))).toEqual([
      "0.5 (25, 50] of 1284",
      "0.95 (100, 250] of 1284",
      "0.99 (100, 250] of 1284",
    ])
  })

  test("a rank above the last bound lands in the open bucket, and no observations read n/a", () => {
    const tail = bucketsOfCounts([10], [1, 99])

    expect([
      rankText(MetricView.rankBucket(tail, 0.5)),
      rankText(MetricView.rankBucket(bucketsOfCounts([10], [0, 0]), 0.5)),
    ]).toEqual(["0.5 > 10 of 100", "0.5 n/a"])
  })

  test("with one observation per bucket, the p50, p95 and p99 buckets end at rank ⌈q × N⌉ for every N up to 500", () => {
    const misplaced = Array.flatMap(Array.range(1, 500), (observations) => {
      const bounds = Array.range(1, observations)
      const buckets = bucketsOfCounts(bounds, [...Array.replicate(1, observations), 0])

      return Function.pipe(
        [0.5, 0.95, 0.99],
        Array.filter((quantile) => {
          const ranked = MetricView.rankBucket(buckets, quantile)

          return !(isInBucket(ranked) && Option.contains(ranked.bucket.upper, Math.ceil(quantile * observations)))
        }),
        Array.map((quantile) => `${quantile} of ${observations}`),
      )
    })

    expect(misplaced).toEqual([])
  })
})

const boundsOf = (label: string) =>
  Array.map([...label.matchAll(/-?\d[\d,]*(?:\.\d+)?(?:E-?\d+)?/g)], (match) =>
    globalThis.Number(match[0].replaceAll(",", "")),
  )

describe("bucket labels", () => {
  test("close fractional bounds stay apart, so a bucket with every observation never reads as empty", () => {
    const close = bucketsOfCounts([10.111, 10.112], [0, 100, 0])

    expect([
      Array.map(close, MetricView.bucketLabel),
      Array.map([0.5, 0.95, 0.99], (quantile) => rankText(MetricView.rankBucket(close, quantile))),
    ]).toEqual([
      ["≤ 10.111", "(10.111, 10.112]", "> 10.112"],
      ["0.5 (10.111, 10.112] of 100", "0.95 (10.111, 10.112] of 100", "0.99 (10.111, 10.112] of 100"],
    ])
  })

  test("bounds that need rounding round outward, so every label contains its whole bucket", () => {
    const pairs: ReadonlyArray<readonly [number, number]> = [
      [10.111, 10.112],
      [1 / 3, 2 / 3],
      [0.2, 0.30000000000000004],
      [1_234_567.891, 1_234_567.892],
      [-0.0001234567, 0.0001234567],
      [0.0000001234567, 0.0000001234568],
      [123_456_789_012_345, 123_456_789_012_346],
      [-5.55555555, -5.55555554],
    ]

    const escaping = Array.filter(pairs, ([lower, upper]) => {
      const [shownLower = Number.NaN, shownUpper = Number.NaN] = boundsOf(
        MetricView.bucketLabel({ lower: Option.some(lower), upper: Option.some(upper) }),
      )

      return !(shownLower <= lower && upper <= shownUpper && shownLower < shownUpper)
    })

    expect([
      escaping,
      MetricView.bucketLabel({ lower: Option.some(1 / 3), upper: Option.some(2 / 3) }),
      MetricView.bucketLabel({ lower: Option.some(0.2), upper: Option.some(0.30000000000000004) }),
    ]).toEqual([[], "(0.333333, 0.666667]", "(0.2, 0.300001]"])
  })
})
