import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as DevToolsSchema from "effect/devtools/DevToolsSchema"

import type { Viewport } from "@efftui/app/scroll.ts"
import { ClientId } from "@efftui/devtools/domain.ts"
import * as MetricsApp from "@efftui/testing/metrics-app.ts"
import * as Details from "@efftui/ui/details.ts"
import { cellWidth } from "@efftui/ui/display-text.ts"
import * as LayoutBudget from "@efftui/ui/layout-budget.ts"

import { rowText } from "./Run.ts"
import type { MetricsFacts } from "./facts.ts"
import { noHistory, recordSnapshot } from "./history.ts"
import { toMetricViews } from "./metric-view.ts"
import { PollingStatus } from "./polling.ts"
import { TreeRow, treeRows } from "./tree.ts"
import { chartDetailsWindow, chartsPane } from "./views/charts/pane.ts"
import * as TreePane from "./views/tree/pane.ts"

const isFactLine = Details.DetailLine.$is("Fact")

const isTextLine = Details.DetailLine.$is("Text")

const contextOf = (
  polls: Array.NonEmptyReadonlyArray<ReadonlyArray<DevToolsSchema.Metric>>,
  body: Viewport,
): MetricsFacts => {
  const snapshots = Array.map(polls, (metrics) => DevToolsSchema.MetricsSnapshot.make({ metrics }))

  return {
    views: toMetricViews(Array.lastNonEmpty(snapshots)),
    history: Array.reduce(snapshots, noHistory, (history, snapshot, index) =>
      recordSnapshot(history, snapshot, DateTime.makeUnsafe(index * 500)),
    ),
    status: PollingStatus.cases.Polling.make({ clientId: ClientId.make(1) }),
    interval: Duration.millis(500),
    lastPoll: Option.some(DateTime.makeUnsafe((polls.length - 1) * 500)),
    now: Option.some(DateTime.makeUnsafe((polls.length - 1) * 500)),
    clients: [],
    expansion: {},
    cursor: Option.none(),
    body,
  }
}

const suffixes: Record<string, number> = { K: 1e3, M: 1e6, B: 1e9, T: 1e12 }

const magnitudeOf = (token: string) => {
  const [, digits = "", exponent, suffix = ""] = /^(-?[\d,]*\.?\d+)(?:E(-?\d+)|([KMBT]))?$/.exec(token) ?? []
  const base = globalThis.Number(digits.replaceAll(",", ""))

  if (exponent !== undefined) {
    return base * 10 ** globalThis.Number(exponent)
  }

  return base * (suffixes[suffix] ?? 1)
}

const reads = (token: string | undefined, value: number) =>
  token !== undefined && Math.abs(magnitudeOf(token) - value) <= Math.abs(value) * 0.005

const readsAfter = (text: string, label: RegExp, value: number) =>
  Array.some([...text.matchAll(new RegExp(label, "g"))], (match) => reads(match[1], value))

const numbersFit = (lines: ReadonlyArray<string>, columns: number) =>
  Array.every(lines, (line) => !/\d/.test(line) || (cellWidth(line) <= columns && !/[\d.,]…|…[\d.,]/.test(line)))

const headerColumns = LayoutBudget.ChartsSplit.$match({
  Beside: (beside) => LayoutBudget.inside(beside.details, beside.roomy).columns,
  Stacked: (stacked) => LayoutBudget.inside(stacked.distribution, false).columns,
})

const bodies = Array.flatMap(Array.range(16, 40), (step) =>
  Array.map([12, 22, 33, 38], (rows): Viewport => ({ columns: step * 5, rows })),
)

const magnitudes = [3.25, 1234.5, 98_765_432.1, 123_456_789_012_345, 1e30, 3e100, 8e307]

const atTop = { chartsScroll: 0, details: 0 }

const headerOf = (context: MetricsFacts) =>
  Array.flatMap(
    Array.range(0, Option.match(chartDetailsWindow(context), { onNone: () => 0, onSome: (window) => window.total })),
    (offset) =>
      Option.match(chartsPane(context, { ...atTop, details: offset }).details, {
        onNone: () => [],
        onSome: (details) => Array.map([...details.header, ...details.distribution], rowText),
      }),
  )

const misreads = (checked: { readonly read: Readonly<Record<string, boolean>> }) =>
  !Record.every(checked.read, (holds) => holds)

describe("numbers in the Metrics details", () => {
  test("a gauge's value, polled range and mean read whole or compact, never cut, at every width", () => {
    const checked = Array.flatMap(magnitudes, (value) =>
      Array.map(bodies, (body) => {
        const context = contextOf([[MetricsApp.gauge("g", value)], [MetricsApp.gauge("g", value * 2)]], body)
        const columns = headerColumns(LayoutBudget.chartsSplit(body))
        const lines = headerOf(context)
        const text = Array.join(lines, " ")

        const read = {
          value: readsAfter(text, /value (\S+)/, value * 2),
          min: readsAfter(text, /polled min (\S+)/, value),
          max: readsAfter(text, /polled max (\S+)/, value * 2),
          mean: readsAfter(text, /mean (\S+) of 2/, value * 1.5),
          fits: numbersFit(lines, columns),
        }

        return { value, body, read, lines }
      }),
    )

    expect(Array.filter(checked, misreads)).toEqual([])
  })

  test("a long bigint counter reads its count whole or compact at every width", () => {
    const count = 123_456_789_012_345_678_901_234_567_890_123n

    const checked = Array.map(bodies, (body) => {
      const lines = headerOf(contextOf([[MetricsApp.counter("c", count)]], body))
      const columns = headerColumns(LayoutBudget.chartsSplit(body))

      const read = {
        count: readsAfter(Array.join(lines, " "), /count (\S+)/, 1.23456789e32),
        fits: numbersFit(lines, columns),
      }

      return { body, lines, read }
    })

    expect(Array.filter(checked, misreads)).toEqual([])
  })

  test("a summary's figures in the Tree details and rows read whole or compact at every width", () => {
    const checked = Array.flatMap(magnitudes, (value) =>
      Array.map(Array.range(24, 160), (columns) => {
        const snapshot = DevToolsSchema.MetricsSnapshot.make({
          metrics: [
            MetricsApp.summary(
              "s",
              [[0.5, value]],
              { count: 2, sum: value * 2, min: value, max: value * 2 },
              { attributes: { unit: "ms" } },
            ),
          ],
        })

        const view = Function.pipe(snapshot, toMetricViews, Array.getUnsafe(0))
        const maybeSeries = Record.get(recordSnapshot(noHistory, snapshot, DateTime.makeUnsafe(0)), view.key)
        const source = { client: Option.none(), interval: Duration.millis(500), lastPoll: Option.none() }
        const lines = TreePane.metricDetails(view, maybeSeries, source, columns).full

        const maybeP50 = Array.findFirst(lines, (line) => isFactLine(line) && line.label === "p50")

        const typeLine = Function.pipe(
          lines,
          Array.filter(isTextLine),
          Array.filter((line) => line.tone === "text"),
          Array.map((line) => line.text),
          Array.join(" "),
        )

        const rows = Function.pipe(
          treeRows([view], { [view.key]: true }),
          Array.filter(TreeRow.$is("Detail")),
          Array.map((row) =>
            rowText(TreePane.treeLine(row, columns, TreePane.treeNames([view], { shown: [view], columns }))),
          ),
        )

        const read = {
          headline: readsAfter(typeLine, /unit ms(?: ·)? (\S+)/, value),
          p50: Option.exists(
            maybeP50,
            (fact) =>
              isFactLine(fact) &&
              reads(fact.value.split(" ")[0], value) &&
              cellWidth(fact.value) <= columns - Details.mostFactLabelCells(columns),
          ),
          sum: reads(
            /Sum\s+(\S+) ms$/.exec(
              Array.findFirst(rows, (row) => row.includes("Sum")).pipe(Option.getOrElse(() => "")),
            )?.[1],
            value * 2,
          ),
          rows: numbersFit(rows, columns),
        }

        return { value, columns, read, rows }
      }),
    )

    expect(Array.filter(checked, misreads)).toEqual([])
  })

  test("two polls of 1e308 read a mean of 1E308", () => {
    expect(
      Function.pipe(
        contextOf([[MetricsApp.gauge("g", 1e308)], [MetricsApp.gauge("g", 1e308)]], { columns: 158, rows: 36 }),
        headerOf,
        Array.get(1),
      ),
    ).toEqual(Option.some("value 1E308 · polled min 1E308 · polled max 1E308 · mean 1E308 of 2 polls"))
  })
})

const nameOf = (row: string) => row.slice(0, row.lastIndexOf("  "))

describe("series that share an id in the Metrics Tree", () => {
  test("each row of a shared id reads apart from the others at every width", () => {
    const routeSets: ReadonlyArray<ReadonlyArray<Readonly<Record<string, string>>>> = [
      [{ route: "/a" }, { route: "/b" }, { route: "/c" }],
      [{ route: `/v1/${"p".repeat(60)}/1` }, { route: `/v1/${"p".repeat(60)}/2` }],
      [{ route: "/a common=foo" }, { route: "/a", common: "foo" }],
      [{ route: "/a\u0007" }, { route: "/a\t" }, { route: "/a\u0008" }],
      [{ route: "/a\u2028b" }, { route: "/a b" }, { route: "/a\u00a0b" }],
      [{ route: 'x"y' }, { route: String.raw`x\"y` }, { route: "x" }],
    ]

    const tagged = Array.flatMap([5, 40, 77], (idLength) =>
      Array.flatMap([10, 75, 160], (commonLength) =>
        Array.map(routeSets, (routes) =>
          Array.map(routes, (tags) =>
            MetricsApp.counter(`http.${"x".repeat(idLength)}`, 1, { shared: `c-${"X".repeat(commonLength)}`, ...tags }),
          ),
        ),
      ),
    )

    const untagged = Array.map([1, 77], (idLength) => [
      MetricsApp.counter(`${"x".repeat(idLength)}\u0007`, 1),
      MetricsApp.counter(`${"x".repeat(idLength)}\t`, 1),
    ])

    const failures = Array.flatMap([...tagged, ...untagged], (metrics) => {
      const views = toMetricViews(DevToolsSchema.MetricsSnapshot.make({ metrics }))

      const tree = Array.map(Array.range(30, 160), (columns) => {
        const shared = TreePane.treeNames(views, { shown: views, columns })

        return {
          columns,
          names: Function.pipe(
            treeRows(views, {}),
            Array.map(Function.flow(TreePane.treeLine(columns, shared), rowText, nameOf)),
          ),
        }
      })

      const charts = Array.map(bodies, (body) => ({
        body,
        names: Array.map(chartsPane(contextOf([metrics], body), atTop).list, (listed) => rowText(listed.row)),
      }))

      return Array.filter([...tree, ...charts], (shown) => Array.dedupe(shown.names).length < shown.names.length)
    })

    expect(failures).toEqual([])
  }, 20_000)

  test("tags with separators or control characters inside read quoted, so their rows differ", () => {
    const views = toMetricViews(
      DevToolsSchema.MetricsSnapshot.make({
        metrics: [
          MetricsApp.counter("same", 1, { route: "/a common=foo" }),
          MetricsApp.counter("same", 1, { route: "/a", common: "foo" }),
          MetricsApp.counter("bell", 1, { route: "/a\u0007" }),
          MetricsApp.counter("bell", 1, { route: "/a\t" }),
        ],
      }),
    )

    expect(
      Array.map(treeRows(views, {}), (row) =>
        rowText(TreePane.treeLine(row, 60, TreePane.treeNames(views, { shown: views, columns: 60 }))),
      ),
    ).toEqual([
      '· C bell  route="/a\\u{9}"                                  1',
      '· C bell  route="/a\\u{7}"                                  1',
      "· C same  route=/a common=foo                              1",
      '· C same  route="/a common=foo"                            1',
    ])
  })

  test("a long common tag gives way to the route that tells two series apart, and a description-only pair is numbered", () => {
    const routes = toMetricViews(
      DevToolsSchema.MetricsSnapshot.make({
        metrics: [
          MetricsApp.counter(`http.${"x".repeat(72)}`, 1, { common: `common-${"X".repeat(75)}`, route: "/a" }),
          MetricsApp.counter(`http.${"x".repeat(72)}`, 1, { common: `common-${"X".repeat(75)}`, route: "/b" }),
        ],
      }),
    )

    const described = toMetricViews(
      DevToolsSchema.MetricsSnapshot.make({
        metrics: [
          MetricsApp.counter("jobs", 1, undefined, { description: "queued" }),
          MetricsApp.counter("jobs", 2, undefined, { description: "done" }),
        ],
      }),
    )

    const lines = (views: typeof routes) =>
      Array.map(treeRows(views, {}), (row) =>
        rowText(TreePane.treeLine(row, 60, TreePane.treeNames(views, { shown: views, columns: 60 }))),
      )

    expect([...lines(routes), ...lines(described)]).toEqual([
      "· C http.…  route=/a common=common-XXXXXXXXXXXXXXXXXXXXX…  1",
      "· C http.…  route=/b common=common-XXXXXXXXXXXXXXXXXXXXX…  1",
      "· C jobs  #1                                               2",
      "· C jobs  #2                                               1",
    ])
  })
})

const shownNumber = String.raw`-?[\d,]*\.?\d+(?:E-?\d+|[KMBT])?`

const exponents: Record<string, string> = { K: "3", M: "6", B: "9", T: "12" }

const exactly = (token: string) => {
  const [, digits = "", exponent, suffix] = new RegExp(`^(-?[\\d,]*\\.?\\d+)(?:E(-?\\d+)|([KMBT]))?$`).exec(token) ?? []

  return globalThis.Number(`${digits.replaceAll(",", "")}e${exponent ?? exponents[suffix ?? ""] ?? "0"}`)
}

type Interval = { readonly lower: Option.Option<number>; readonly upper: Option.Option<number> }

const intervalsIn = (text: string): ReadonlyArray<Interval> =>
  Array.map(
    [
      ...text.matchAll(
        new RegExp(`\\((${shownNumber}), (${shownNumber})\\]|≤ (${shownNumber})|> (${shownNumber})`, "g"),
      ),
    ],
    ([, lower, upper, atMost, above]): Interval => ({
      lower: Option.map(Option.fromUndefinedOr(lower ?? above), exactly),
      upper: Option.map(Option.fromUndefinedOr(upper ?? atMost), exactly),
    }),
  )

const sameSide = (
  maybeShown: Option.Option<number>,
  maybeBound: Option.Option<number>,
  holds: (shown: number, bound: number) => boolean,
) =>
  Option.isSome(maybeShown) === Option.isSome(maybeBound) &&
  Option.all([maybeShown, maybeBound]).pipe(
    Option.map(([outer, inner]) => holds(outer, inner)),
    Option.getOrElse(() => true),
  )

const contains = (shown: Interval, bucket: Interval) =>
  sameSide(shown.lower, bucket.lower, (outer, inner) => outer <= inner) &&
  sameSide(shown.upper, bucket.upper, (outer, inner) => inner <= outer)

const between = (low: number, high: number): Interval => ({ lower: Option.some(low), upper: Option.some(high) })

const allIn = (low: number, high: number): ReadonlyArray<Interval> => [
  { lower: Option.none(), upper: Option.some(low) },
  between(low, high),
  { lower: Option.some(high), upper: Option.none() },
]

const boundPairs: ReadonlyArray<readonly [number, number]> = [
  [1e15, 2e15],
  [1e30, 2e30],
  [1e100, 2e100],
  [1e307, 1e308],
  [-1.7976931348623157e308, 1.7976931348623157e308],
  [-1e30, 1e30],
  [-5.55555555, -5.55555554],
  [1_234_567.891, 1_234_567.892],
]

const histogramIn = ([low, high]: readonly [number, number]) =>
  MetricsApp.observedHistogram(
    "bound",
    [
      [low, 0],
      [high, 10],
    ],
    { count: 10, sum: high, min: high, max: high },
    { unit: "bytes" },
  )

const readsTruly = (lines: ReadonlyArray<string>, buckets: ReadonlyArray<Interval>) => {
  const shown = Array.flatMap(lines, intervalsIn)

  return (
    Array.every(buckets, (bucket) => Array.some(shown, (interval) => contains(interval, bucket))) &&
    Array.every(shown, (interval) => Array.some(buckets, (bucket) => contains(interval, bucket)))
  )
}

const detailTexts = (lines: ReadonlyArray<Details.DetailLine>) =>
  Array.map(
    lines,
    Details.DetailLine.$match({
      Title: (title) => title.text,
      Heading: (heading) => heading.text,
      Text: (line) => line.text,
      Fact: (fact) => `${fact.label} ${fact.value}`,
      Hint: (hint) => hint.text,
      Blank: () => "",
    }),
  )

const factsFit = (lines: ReadonlyArray<Details.DetailLine>, columns: number) =>
  Array.every(lines, (line) =>
    isFactLine(line)
      ? numbersFit([line.value], columns - Details.mostFactLabelCells(columns))
      : numbersFit(detailTexts([line]), columns),
  )

const viewAndSeries = (metrics: ReadonlyArray<DevToolsSchema.Metric>) => {
  const snapshot = DevToolsSchema.MetricsSnapshot.make({ metrics })
  const view = Array.getUnsafe(toMetricViews(snapshot), 0)

  return { view, series: Record.get(recordSnapshot(noHistory, snapshot, DateTime.makeUnsafe(0)), view.key) }
}

const noSource = { client: Option.none(), interval: Duration.millis(500), lastPoll: Option.none() }

describe("histogram bounds in the Metrics details", () => {
  test("in Charts every bucket and rank reads as a whole interval that contains it, at every width", () => {
    const checked = Array.flatMap(boundPairs, (pair) =>
      Array.map(bodies, (body) => {
        const lines = headerOf(contextOf([[histogramIn(pair)], [histogramIn(pair)]], body))

        const read = {
          fits: numbersFit(lines, headerColumns(LayoutBudget.chartsSplit(body))),
          true: readsTruly(lines, allIn(...pair)),
        }

        return { pair, body, read, lines }
      }),
    )

    expect(Array.filter(checked, misreads)).toEqual([])
  })

  test("in the Tree every bucket row, rank and summary line reads whole intervals that contain their buckets", () => {
    const checked = Array.flatMap(boundPairs, (pair) =>
      Array.map(Array.range(24, 160), (columns) => {
        const { view, series: maybeSeries } = viewAndSeries([histogramIn(pair)])
        const details = TreePane.metricDetails(view, maybeSeries, noSource, columns)
        const summaryLines = Array.map(details.summary, (ranked) => ranked.line)

        const bucketRows = Function.pipe(
          treeRows([view], { [view.key]: true }),
          Array.filter(TreeRow.$is("Detail")),
          Array.drop(4),
          Array.map((row) =>
            rowText(TreePane.treeLine(row, columns, TreePane.treeNames([view], { shown: [view], columns }))),
          ),
        )

        const rankText = Array.join(detailTexts(details.full), " ")

        const read = {
          rows: numbersFit(bucketRows, columns),
          rowsTrue: Function.pipe(
            bucketRows,
            Array.zip(allIn(...pair)),
            Array.every(([row, bucket]) => Array.every(intervalsIn(row), (interval) => contains(interval, bucket))),
          ),
          rowsWhole: columns < 40 || Array.every(bucketRows, (row) => intervalsIn(row).length === 1),
          facts: factsFit(details.full, columns),
          ranks: readsTruly([rankText], [between(...pair)]),
          summary: factsFit(summaryLines, columns) && readsTruly(detailTexts(summaryLines), [between(...pair)]),
        }

        return { pair, columns, read, bucketRows }
      }),
    )

    expect(Array.filter(checked, misreads)).toEqual([])
  })
})

const payloadsAt = (metric: DevToolsSchema.Metric, columns: number) => {
  const { view, series: maybeSeries } = viewAndSeries([metric])

  return Function.pipe(
    TreePane.metricDetails(view, maybeSeries, noSource, columns).full,
    Array.map(Details.copyOf),
    Array.getSomes,
    Array.map((copy) => `${copy.name}: ${copy.text}`),
    Array.dedupe,
  )
}

describe("copying a Metrics details fact", () => {
  test("copies the same payloads at every width, built from the original values", () => {
    const kinds = [
      MetricsApp.counter("c", 123_456_789_012_345_678_901_234_567_890_123n, { route: "/a common=foo\u0007" }),
      MetricsApp.gauge("g", 1.2345678901234568e30, { attributes: { unit: "ms" }, description: "pool" }),
      MetricsApp.frequency("f", { "a b": 3 }, { attributes: { kind: "x\ty" } }),
      MetricsApp.observedHistogram(
        "h",
        [
          [1.2345678901234568e30, 0],
          [2.5e30, 3],
        ],
        { count: 3, sum: 6e30, min: 1.5e30, max: 2.5e30 },
        { unit: "bytes" },
      ),
      MetricsApp.summary(
        "s",
        [
          [0.5, 1.2345678901234568e30],
          [0.99, undefined],
        ],
        { count: 1, sum: 1.2345678901234568e30, min: 1.2345678901234568e30, max: 1.2345678901234568e30 },
        { attributes: { unit: "ms" } },
      ),
    ]

    const varying = Array.filter(kinds, (metric) =>
      Array.some(
        Array.range(24, 160),
        (columns) => Array.join(payloadsAt(metric, columns), "\n") !== Array.join(payloadsAt(metric, 160), "\n"),
      ),
    )

    const histogramRank = "(1,234,560,000,000,000,000,000,000,000,000, 2,500,000,000,000,000,000,000,000,000,000] bytes"

    expect([
      Array.map(varying, (metric) => metric.id),
      Array.flatMap(kinds, (metric) => payloadsAt(metric, 30)),
    ]).toEqual([
      [],
      [
        "the ID of c: c",
        "c: 123,456,789,012,345,678,901,234,567,890,123",
        "route: /a common=foo\u0007",
        "the ID of g: g",
        "g: 1,234,567,890,123,456,800,000,000,000,000 ms",
        "the description of g: pool",
        "the ID of f: f",
        "f: 3",
        "kind: x\ty",
        "the ID of h: h",
        "h: 1,999,999,999,999,999,800,000,000,000,000.00 bytes (mean)",
        `p50 of h: ${histogramRank}`,
        `p95 of h: ${histogramRank}`,
        `p99 of h: ${histogramRank}`,
        "the ID of s: s",
        "s: 1,234,567,890,123,456,800,000,000,000,000 ms (p50)",
        "p50 of s: 1,234,567,890,123,456,800,000,000,000,000 ms",
        "p99 of s: n/a",
      ],
    ])
  })
})
