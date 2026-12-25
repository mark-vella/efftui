import { describe, expect, setDefaultTimeout, test } from "bun:test"
import * as Array from "effect/Array"
import * as Config from "effect/Config"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Ref from "effect/Ref"
import type * as DevToolsSchema from "effect/devtools/DevToolsSchema"

import type { AppLayer } from "@efftui/app/runtime.ts"
import { ClientId } from "@efftui/devtools/domain.ts"
import { terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import { appLayerOn } from "@efftui/testing/app-layer.ts"
import * as AppSession from "@efftui/testing/app-session.ts"
import { onDisk } from "@efftui/testing/disk.ts"
import * as MetricsApp from "@efftui/testing/metrics-app.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as Fixtures from "@efftui/tracer/fixtures.ts"
import type { TestRendererSetup } from "@opentui/core/testing"

Duration.seconds(15).pipe(Duration.toMillis, setDefaultTimeout)

const poll = (
  requests: number,
  inFlight: number,
  latency: readonly [atMost10: number, atMost20: number, count: number, sum: number],
  statuses: Readonly<Record<string, number>>,
  query: readonly [p50: number | undefined, p99: number | undefined],
) => [
  MetricsApp.summary(
    "db.query",
    [
      [0.5, query[0]],
      [0.99, query[1]],
    ],
    { count: latency[2] * 2, sum: latency[3] * 2, min: 1, max: 60 },
    { description: "Query time", attributes: { unit: "ms" } },
  ),
  MetricsApp.gauge("http.in_flight", inFlight),
  MetricsApp.observedHistogram(
    "http.latency",
    [
      [10, latency[0]],
      [20, latency[1]],
    ],
    { count: latency[2], sum: latency[3], min: 4, max: 31 },
    { unit: "ms", route: "/checkout" },
    { description: "Request time" },
  ),
  MetricsApp.counter("http.requests", requests),
  MetricsApp.frequency("http.status", statuses),
]

const polls = [
  poll(0, 1, [0, 0, 0, 0], { "200": 0, "500": 0 }, [undefined, undefined]),
  poll(2, 3, [1, 2, 3, 45], { "200": 2, "500": 0 }, [10, 30]),
  poll(6, 2, [2, 4, 5, 75], { "200": 5, "500": 1 }, [12, 20]),
  poll(12, 4, [2, 5, 7, 125], { "200": 10, "500": 2 }, [11, 40]),
  poll(20, 3, [3, 6, 8, 140], { "200": 17, "500": 3 }, [14, 35]),
] as const

const polling = { client: ClientId.make(1), every: Duration.millis(500) }

const appOf =
  (metricPolls: Array.NonEmptyReadonlyArray<ReadonlyArray<DevToolsSchema.Metric>>) =>
  (copies: Ref.Ref<ReadonlyArray<string>>): AppLayer =>
    MetricsApp.writablePolledMetrics(metricPolls, polling).pipe(
      Layer.provideMerge(appLayerOn(0, terminalRecordingLayer(copies))),
    )

const charting = appOf(polls)

const latencyBounds = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512]

const latencyIn = (counts: ReadonlyArray<number>, sum: number) =>
  MetricsApp.observedHistogram(
    "db.latency",
    Array.zip(
      latencyBounds,
      Array.map(latencyBounds, (_, index) => Number.sumAll(Array.take(counts, index + 1))),
    ),
    { count: Number.sumAll(counts), sum },
  )

const busyTail = [
  [latencyIn([0, 0, 0, 1, 1, 2, 4, 8, 14, 6, 2], 7000)],
  [latencyIn([0, 0, 1, 2, 3, 5, 9, 17, 28, 12, 4], 14_000)],
] as const

const manySeries = [
  Array.map(Array.range(1, 500), (index) => MetricsApp.counter(`series.${`${index}`.padStart(3, "0")}`, index)),
] as const

type Showing = {
  readonly width: number
  readonly height: number
  readonly layer?: ((copies: Ref.Ref<ReadonlyArray<string>>) => AppLayer) | undefined
  readonly ready?: string | undefined
}

const showCharts = async (showing: Showing) => {
  const { width, height, layer = charting, ready = "History" } = showing

  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const setup = await AppSession.startSession(layer(copies), { width, height })

  await AppSession.press(setup, "]")
  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "Metrics · Tree")
  await AppSession.press(setup, "v")
  await AppSession.frameShowing(setup, ready)

  return { setup, copies }
}

const framed = (setup: TestRendererSetup) => setup.captureCharFrame().split("\n")

const panel = (setup: TestRendererSetup, title: string) => {
  const lines = framed(setup)
  const maybeTop = Array.findFirstIndex(lines, (line) => line.includes(`┌─ ${title}`))

  return Option.match(maybeTop, {
    onNone: (): ReadonlyArray<string> => [],
    onSome: (row) => {
      const header = lines[row] ?? ""
      const left = header.lastIndexOf("┌", header.indexOf(`┌─ ${title}`))
      const right = header.indexOf("┐", left)
      const below = Array.drop(lines, row + 1)

      const height = Function.pipe(
        below,
        Array.findFirstIndex((line) => line.charAt(left) === "└"),
        Option.getOrElse(() => below.length),
      )

      return Function.pipe(
        below,
        Array.take(height),
        Array.map((line) => line.slice(left + 1, right).trimEnd()),
      )
    },
  })
}

const titleOf = (setup: TestRendererSetup, start: string) =>
  Option.getOrElse(
    Array.findFirst(framed(setup), (line) => line.includes(`┌─ ${start}`)).pipe(
      Option.map((line) => line.slice(line.indexOf(`┌─ ${start}`) + 3).split(" ─")[0] ?? ""),
    ),
    () => "",
  )

const copiesReach = async (
  setup: TestRendererSetup,
  copies: Ref.Ref<ReadonlyArray<string>>,
  count: number,
  pass = 0,
) => {
  if (Ref.getUnsafe(copies).length >= count) {
    return
  }

  expect(pass).toBeLessThan(600)

  await AppSession.nextFrame(setup)

  await copiesReach(setup, copies, count, pass + 1)
}

describe("the Metrics' Charts view at 160x40", () => {
  test("lists every series with its sparkline and value, and shows the selected one's header, distribution and history beside", async () => {
    const { setup } = await showCharts({ width: 160, height: 40, ready: "History · p50" })
    const list = panel(setup, "Metrics · sparkline per series")
    const details = panel(setup, "db.query · Summary")

    expect(Function.pipe(list, Array.drop(2), Array.take(5))).toEqual([
      " S db.query                                  ▁▅▃█       14 ms (p50)",
      " G http.in_flight                           ▁▆▃█▆                 3",
      " H http.latency route=/checkout              ▁▁█▁   17.50 ms (mean)",
      " C http.requests                             ▁▃▆█                20",
      " F http.status                               ▁▃▆█                20",
    ])
    expect(Array.takeRight(list, 2)).toEqual([
      " C counter · G gauge · H histogram · S summary · F frequency",
      " rows 1–5 of 5 · selected 1",
    ])
    expect(Array.take(details, 9)).toEqual([
      " db.query · Summary · ms · 14 ms (p50)",
      " Query time",
      " lifetime count 16 · sum 280 ms · min 1 ms · max 60 ms",
      "",
      " Distribution · quantiles at the last poll (ms)",
      " p50 ███████████████████████████████▋                                                14",
      " p99 ███████████████████████████████████████████████████████████████████████████████ 35",
      " client-reported quantiles · over the client's own window · its size is not reported",
      "",
    ])
    expect(details[9]).toBe(" History · p50 ─  p99 ─  at each poll (ms)")
    expect(Array.filter(details, (line) => /last poll( \d|$)/.test(line))).toEqual([
      expect.stringMatching(/^ {70,}−1\.5s last poll$/),
      expect.stringMatching(/^ newest 4 of 4 points · 5 polls kept · .*every 500ms · last poll \d\d:\d\d:\d\d$/),
    ])
  })

  test("a histogram names its rank buckets, the estimator and the population, and its lifetime figures", async () => {
    const { setup } = await showCharts({ width: 160, height: 40, ready: "History · p50" })

    await AppSession.pressEach(setup, ["j", "j"])
    await AppSession.frameShowing(setup, "http.latency · Histogram")

    expect(Array.take(panel(setup, "http.latency · Histogram"), 11)).toEqual([
      " http.latency · Histogram · ms · 17.50 ms (mean)",
      " route=/checkout · Request time",
      " count 8 · sum 140 ms · min 4 ms · max 31 ms · since client start",
      "",
      " Distribution · observations per bucket since client start (ms)",
      " ≤ 10     ███████████████████████████████████████████████████████████████████████████ 3",
      " (10, 20] ███████████████████████████████████████████████████████████████████████████ 3",
      " > 20     ██████████████████████████████████████████████████                          2",
      " p50 (10, 20] ms · p95 > 20 ms · p99 > 20 ms",
      " nearest-rank buckets, not values · of 8 observations · since client start",
      "",
    ])
  })
})

describe("the Metrics' Charts view at 80x24", () => {
  test("the list sits above, and the selected metric and its History sit side by side below", async () => {
    const { setup } = await showCharts({ width: 80, height: 24 })

    expect(titleOf(setup, "Metrics")).toBe("Metrics · rows 1–3 of 5 · ↓ 2 below · selected 1")
    expect(panel(setup, "db.query")).toEqual([
      "Summary · ms · 14 ms (p50)",
      "Distribution (ms)",
      "p50 ████████████▍                   14",
      "p99 ███████████████████████████████ 35",
      "client-reported quantiles",
      "over the client's own window",
      "its size is not reported",
      "",
      "",
      "",
      "",
      "",
    ])
    expect(panel(setup, "History")[0]).toBe("p50 ─  p99 ─  at each poll (ms)")
  })

  test("tab accents both lower panels together and not the list, and j/k then scroll the details, not the selection", async () => {
    const { setup } = await showCharts({
      width: 80,
      height: 24,
      layer: appOf(busyTail),
      ready: "History",
    })

    const before = panel(setup, "db.latency")

    await AppSession.press(setup, "TAB")
    await AppSession.frameShowing(setup, "j/k scroll")

    const accents = Array.map(["Metrics ·", "db.latency", "History"], (title) =>
      Function.pipe(
        setup.captureSpans().lines,
        Array.flatMap((line) => line.spans),
        Array.findFirst((textSpan) => textSpan.text.includes(` ${title}`)),
        Option.map((textSpan) => textSpan.fg.toInts().join(",")),
        Option.getOrElse(() => ""),
      ),
    )

    await AppSession.pressEach(setup, ["j", "j"])

    const scrolled = panel(setup, "db.latency")

    expect([accents[1] === accents[2], accents[0] === accents[1]]).toEqual([true, false])
    expect([Array.last(before), Array.last(scrolled)]).toEqual([
      Option.some("↑ 4 above · ↓ 3 below"),
      Option.some("↑ 6 above · ↓ 1 below"),
    ])
    expect(titleOf(setup, "Metrics")).toBe("Metrics · rows 1–1 of 1 · selected 1")
  })

  test("r, p, + and - work with the details focused, and the History states the interval", async () => {
    const { setup } = await showCharts({ width: 80, height: 24 })

    await AppSession.press(setup, "TAB")
    await AppSession.press(setup, "+")
    await AppSession.frameShowing(setup, "every 1s")
    await AppSession.press(setup, "r")
    await AppSession.frameShowing(setup, "Metrics cleared.")

    const cleared = panel(setup, "Metrics")

    await AppSession.press(setup, "p")
    await AppSession.frameShowing(setup, "S db.query")
    await AppSession.press(setup, "-")
    await AppSession.press(setup, "-")
    await AppSession.frameShowing(setup, "every 250ms")

    expect(cleared).toEqual([
      "Paused - press p to resume · 0 series · every 1s",
      "Metrics cleared.",
      "Each metric gets a sparkline here, and the selected one its charts.",
    ])
  })

  test("a list of 500 series reads its position honestly as the selection moves", async () => {
    const { setup } = await showCharts({ width: 80, height: 24, layer: appOf(manySeries), ready: "series.001" })

    const first = titleOf(setup, "Metrics")

    await AppSession.pressEach(setup, ["j", "j", "j", "j", "j"])

    expect([first, titleOf(setup, "Metrics")]).toEqual([
      "Metrics · rows 1–3 of 500 · ↓ 497 below · selected 1",
      "Metrics · rows 4–6 of 500 · ↑ 3 above · ↓ 494 below · selected 6",
    ])
  })
})

test("Tree and Charts share one selection: moving in either shows the same metric in the other", async () => {
  const { setup } = await showCharts({ width: 120, height: 35, ready: "History · p50" })

  await AppSession.pressEach(setup, ["j", "j"])
  await AppSession.frameShowing(setup, "http.latency · Histogram")
  await AppSession.press(setup, "v", { shift: true })
  await AppSession.frameShowing(setup, "Metrics · Tree")

  const maybeInTree = Array.findFirst(panel(setup, "Selected metric"), (line) => line.trim() !== "")

  await AppSession.press(setup, "j")
  await AppSession.press(setup, "v")
  await AppSession.frameShowing(setup, "http.requests · Counter")

  expect(maybeInTree).toEqual(Option.some(" http.latency"))
})

test("the Tree's details cursor stays on its line through a switch to Charts and back", async () => {
  const { setup, copies } = await showTree({ width: 120, height: 35 })

  await AppSession.pressEach(setup, ["TAB", "j", "j", "y"])
  await AppSession.frameShowing(setup, "Copied")
  await AppSession.press(setup, "v")
  await AppSession.frameShowing(setup, "History")
  await AppSession.press(setup, "v", { shift: true })
  await AppSession.frameShowing(setup, "Metrics · Tree")
  await AppSession.press(setup, "y")
  await copiesReach(setup, copies, 2)

  expect([Ref.getUnsafe(copies), AppSession.noticeRow(setup)]).toEqual([
    ["Query time", "Query time"],
    " Copied the description of db.query: Query time",
  ])
})

test("y copies the selected metric's latest value", async () => {
  const { setup, copies } = await showCharts({ width: 120, height: 35, ready: "History · p50" })

  await AppSession.press(setup, "y")
  await copiesReach(setup, copies, 1)
  await AppSession.pressEach(setup, ["j", "j"])
  await AppSession.press(setup, "y")
  await AppSession.frameShowing(setup, "Copied http.latency")

  expect([Ref.getUnsafe(copies), AppSession.noticeRow(setup)]).toEqual([
    ["14 ms (p50)", "17.50 ms (mean)"],
    " Copied http.latency: 17.50 ms (mean)",
  ])
})

test("the status line offers each view's keys and the section's actions in both focuses", async () => {
  const { setup } = await showCharts({ width: 160, height: 40 })
  const charts = AppSession.statusRow(setup)

  await AppSession.press(setup, "TAB")

  const details = AppSession.statusRow(setup)

  expect([charts, details]).toEqual([
    " q quit  ? help  ctrl+x menu  v view  j/k select  r clear and pause  p resume  +/- interval  y copy  o location  tab/shift+tab pane  [/] section",
    " q quit  ? help  ctrl+x menu  v view  j/k scroll  r clear and pause  p resume  +/- interval  y copy  o location  tab/shift+tab pane  [/] section",
  ])
})

const showTree = async (showing: Showing) => {
  const { width, height, layer = charting, ready = "Selected metric" } = showing

  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const setup = await AppSession.startSession(layer(copies), { width, height })

  await AppSession.press(setup, "]")
  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "Metrics · Tree")
  await AppSession.frameShowing(setup, ready)

  return { setup, copies }
}

const manyTags = Record.fromEntries(
  Array.map(Array.range(0, 29), (index) => [`tag${index}`, `${index}`.padStart(35, "v")] as const),
)

const tagsShown = (lines: ReadonlyArray<string>) =>
  Array.flatMap(lines, (line) => Array.map([...line.matchAll(/tag(\d+)=v+\d+/g)], (match) => match[1] ?? ""))

const sharedLongId = `http.${"x".repeat(72)}`

const twoRoutes = [
  [MetricsApp.counter(sharedLongId, 1, { route: "/a" }), MetricsApp.counter(sharedLongId, 1, { route: "/b" })],
] as const

const largeGauge = [
  [MetricsApp.gauge("pool.bytes", 123_456_789_012_345)],
  [MetricsApp.gauge("pool.bytes", 987_654_321_098_765)],
] as const

const largeSummary = [
  [MetricsApp.summary("db.query", [[0.5, 123_456_789_012.12]], { count: 1, sum: 1 }, { attributes: { unit: "ms" } })],
] as const

const sharedCommonTag = Array.map(["/a", "/b"], (route) =>
  MetricsApp.counter(sharedLongId, 1, { common: `common-${"X".repeat(75)}`, route }),
)

const hugeGauge = [[MetricsApp.gauge("huge", 1e30)], [MetricsApp.gauge("huge", 2e30)]] as const

const longUnit = { attributes: { unit: Array.join(Array.replicate("bytes per request", 8), " ") } }

const longUnitGauge = [[MetricsApp.gauge("pool", 3, longUnit)], [MetricsApp.gauge("pool", 5, longUnit)]] as const

const longRoute = `raw-route-${"X".repeat(90)}`

const hostileRoute = "raw\u001b[31mred\u0007 \u202eevil\ttab"

describe("the Metrics' Tree and Charts with large or unusual data", () => {
  test("at 120x35 a metric with 30 long tags keeps its History, and details j reaches every tag", async () => {
    const { setup } = await showCharts({
      width: 120,
      height: 35,
      layer: appOf([[MetricsApp.counter("requests", 1, manyTags)], [MetricsApp.counter("requests", 2, manyTags)]]),
      ready: "requests · Counter",
    })

    const first = panel(setup, "requests · Counter")

    await AppSession.press(setup, "TAB")

    const seen = [
      ...tagsShown(first),
      ...Array.flatten(
        await AppSession.inOrder(Array.range(1, 40), async () => {
          await AppSession.press(setup, "j")

          return tagsShown(panel(setup, "requests · Counter"))
        }),
      ),
    ]

    expect([
      Array.some(first, (line) => line.startsWith(" History · ")),
      Array.dedupe(seen).toSorted((a, b) => globalThis.Number(a) - globalThis.Number(b)),
    ]).toEqual([true, Array.map(Array.range(0, 29), (index) => `${index}`)])
  })

  test("at 80x24 a Charts history with no finite point still states the interval and the last poll", async () => {
    const { setup } = await showCharts({
      width: 80,
      height: 24,
      layer: appOf([
        [MetricsApp.summary("render", [[0.5, undefined]])],
        [MetricsApp.summary("render", [[0.5, undefined]])],
      ]),
      ready: "No quantile values yet.",
    })

    expect(panel(setup, "History").join("\n")).toMatch(/every 500ms[\s\S]*last poll \d\d:\d\d:\d\d/)
  })

  test("at 80x24 an unanswered first metrics request explains the wait in Tree and Charts", async () => {
    const { setup, scope } = await AppSession.mountSession(appLayerOn(0), { width: 80, height: 24 })

    await AppSession.frameShowing(setup, "? help")
    await AppSession.press(setup, "s")

    const port = globalThis.Number(
      /server listening on :(\d+)/.exec(await AppSession.frameShowing(setup, "server listening on :"))?.[1],
    )

    await AppSession.inScope(
      scope,
      MetricsApp.connectMetricsApp(port, [MetricsApp.counter("requests", 123)], {
        unanswered: Array.range(1, 101),
      }).pipe(Effect.asVoid),
    )
    await AppSession.press(setup, "]")
    await AppSession.press(setup, "]")

    const tree = await AppSession.frameShowing(
      setup,
      "The client has not answered the metrics request.",
      Duration.seconds(5),
    )

    expect(tree).toContain("Waiting for that reply. Check that your app is still running.")

    await AppSession.press(setup, "v")

    const charts = await AppSession.frameShowing(setup, "The client has not answered the metrics request.")

    expect(charts).toContain("Waiting for that reply. Check that your app is still running.")
  })

  for (const [width, height] of [
    [120, 35],
    [80, 24],
  ] as const) {
    test(`at ${width}x${height} a gauge's polled range keeps its values whole in Charts`, async () => {
      const { setup } = await showCharts({ width, height, layer: appOf(largeGauge), ready: "pool.bytes" })
      const shown = panel(setup, "pool.bytes").join("\n")

      expect([shown.includes("123,456,789,012,345"), shown.includes("987,654,321,098,765")]).toEqual([true, true])
    })

    test(`at ${width}x${height} a summary's type line keeps its p50 whole in the Tree details`, async () => {
      const { setup } = await showTree({ width, height, layer: appOf(largeSummary) })

      await AppSession.press(setup, "TAB")

      expect(panel(setup, "Selected metric").join("\n")).toContain("123,456,789,012.12 ms (p50)")
    })

    test(`at ${width}x${height} a bigint counter's type line keeps its count whole in the Tree details`, async () => {
      const { setup } = await showTree({
        width,
        height,
        layer: appOf([[MetricsApp.counter("big", 123_456_789_012_345_678_901_234n, { unit: "bytes" })]]),
      })

      await AppSession.press(setup, "TAB")

      expect(panel(setup, "Selected metric").join("\n")).toContain("123,456,789,012,345,678,901,234 bytes")
    })

    test(`at ${width}x${height} two series of one long id each show the route that tells them apart`, async () => {
      const { setup } = await showTree({ width, height, layer: appOf(twoRoutes), ready: "rows 1–2 of 2" })
      const tree = panel(setup, "Metrics · Tree")

      expect([
        Array.some(tree, (line) => line.includes("route=/a")),
        Array.some(tree, (line) => line.includes("route=/b")),
      ]).toEqual([true, true])
    })
  }

  test("at 80x24 a gauge of 1e30 then 2e30 reads every number whole or compact, and its last fact", async () => {
    const { setup } = await showCharts({ width: 80, height: 24, layer: appOf(hugeGauge), ready: "huge" })

    expect(panel(setup, "huge")).toEqual([
      "Gauge · 2E30",
      "value 2E30 · polled min 1E30",
      "polled max 2E30",
      "mean 1.5E30 of 2 polls",
      "Distribution",
      "A gauge has no distribution.",
      "",
      "",
      "",
      "",
      "",
      "",
    ])
  })

  test("at 80x24 a header too tall for the panel scrolls with the details, down to the last fact", async () => {
    const { setup } = await showCharts({ width: 80, height: 24, layer: appOf(longUnitGauge), ready: "pool" })
    const first = panel(setup, "pool")

    await AppSession.press(setup, "TAB")
    await AppSession.pressEach(setup, Array.replicate("j", 30))

    expect([
      first.some((line) => line.includes("A gauge has no distribution.")),
      panel(setup, "pool").some((line) => line.includes("A gauge has no distribution.")),
    ]).toEqual([false, true])
  })

  test("at 80x24 two polls of 1e308 read a mean of 1E308", async () => {
    const { setup } = await showCharts({
      width: 80,
      height: 24,
      layer: appOf([[MetricsApp.gauge("finite", 1e308)], [MetricsApp.gauge("finite", 1e308)]]),
      ready: "finite",
    })

    expect(panel(setup, "finite").join("\n")).toContain("mean 1E308 of 2 polls")
  })

  for (const [width, height] of [
    [120, 35],
    [80, 24],
  ] as const) {
    test(`at ${width}x${height} a long tag both series share gives way to the route that tells them apart`, async () => {
      const { setup } = await showTree({ width, height, layer: appOf([sharedCommonTag]), ready: "rows 1–2 of 2" })
      const tree = panel(setup, "Metrics · Tree")

      expect([
        Array.some(tree, (line) => line.includes("route=/a common=")),
        Array.some(tree, (line) => line.includes("route=/b common=")),
      ]).toEqual([true, true])
    })
  }

  test("at 120x35 y on a details fact copies its raw value, a long or hostile tag included", async () => {
    const { setup, copies } = await showTree({
      width: 120,
      height: 35,
      layer: appOf([
        [
          MetricsApp.counter("requests", 123, { route: longRoute }),
          MetricsApp.counter("sessions", 7, { route: hostileRoute }),
        ],
      ]),
      ready: "Selected metric",
    })

    await AppSession.press(setup, "TAB")
    await AppSession.pressEach(setup, ["j", "j", "j", "j"])
    await AppSession.press(setup, "y")
    await copiesReach(setup, copies, 1)
    await AppSession.press(setup, "TAB", { shift: true })
    await AppSession.press(setup, "j")
    await AppSession.press(setup, "TAB")
    await AppSession.pressEach(setup, ["j", "j", "j", "j"])
    await AppSession.press(setup, "y")
    await copiesReach(setup, copies, 2)

    expect(Ref.getUnsafe(copies)).toEqual([longRoute, hostileRoute])
  })

  for (const [width, height] of [
    [160, 40],
    [80, 24],
  ] as const) {
    test(`at ${width}x${height} a request left unanswered shows the Tree's summary stalled`, async () => {
      const { setup, scope } = await AppSession.mountSession(appLayerOn(0), { width, height })

      await AppSession.frameShowing(setup, "? help")
      await AppSession.press(setup, "s")

      const port = globalThis.Number(
        /server listening on :(\d+)/.exec(await AppSession.frameShowing(setup, "server listening on :"))?.[1],
      )

      await AppSession.inScope(
        scope,
        MetricsApp.connectMetricsApp(port, [MetricsApp.counter("requests", 123)], {
          unanswered: Array.range(2, 101),
        }).pipe(Effect.asVoid),
      )
      await AppSession.press(setup, "]")
      await AppSession.press(setup, "]")
      await AppSession.frameShowing(setup, "Metrics · Tree")

      const frame = await AppSession.frameShowing(setup, "Stalled - no reply for", Duration.seconds(5))

      expect(frame).toMatch(/│ ?Stalled - no reply for [\d.]+s · (metrics-app · )?1 series · every 500ms · last poll/)
    })
  }

  test("at 80x24 a single reply then silence shows Charts stalled, with the interval and the last poll", async () => {
    const { setup, scope } = await AppSession.mountSession(appLayerOn(0), { width: 80, height: 24 })

    await AppSession.frameShowing(setup, "? help")
    await AppSession.press(setup, "s")

    const port = globalThis.Number(
      /server listening on :(\d+)/.exec(await AppSession.frameShowing(setup, "server listening on :"))?.[1],
    )

    await AppSession.inScope(
      scope,
      MetricsApp.connectMetricsApp(port, [MetricsApp.counter("requests", 123)], {
        unanswered: Array.range(2, 101),
      }).pipe(Effect.asVoid),
    )
    await AppSession.press(setup, "]")
    await AppSession.press(setup, "]")
    await AppSession.frameShowing(setup, "requests")
    await AppSession.press(setup, "v")
    await AppSession.frameShowing(setup, "Counter · 123")
    await AppSession.frameShowing(setup, "stalled - no reply for", Duration.seconds(8))

    expect(panel(setup, "History").join("\n")).toMatch(
      /stalled - no reply for [\d.]+s[\s\S]*every 500ms[\s\S]*last poll \d\d:\d\d:\d\d/,
    )
  })
})

const boundHistogram = MetricsApp.observedHistogram(
  "bound",
  [
    [1e30, 1],
    [1e31, 1],
  ],
  { count: 1, sum: 1e30, min: 1e30, max: 1e30 },
  { unit: "bytes" },
)

const separatedTags = [
  MetricsApp.counter("same", 1, { route: "/a common=foo" }),
  MetricsApp.counter("same", 1, { route: "/a", common: "foo" }),
  MetricsApp.counter("bell", 1, { route: "/a\u0007" }),
  MetricsApp.counter("bell", 1, { route: "/a\t" }),
]

const preciseQuantile = 1.2345678901234568e30

const preciseSummary = MetricsApp.summary(
  "query",
  [[0.5, preciseQuantile]],
  { count: 1, sum: preciseQuantile, min: preciseQuantile, max: preciseQuantile },
  { attributes: { unit: "ms" } },
)

const crowdedHeader = Layer.effectDiscard(
  SpanStore.use((store) =>
    Effect.forEach(
      Array.range(1, 500),
      (index) =>
        store.ingest(
          Fixtures.reported(
            Fixtures.span({
              spanId: `span-${index}`,
              traceId: `trace-${index}`,
              name: "work",
              status: Fixtures.succeededBetween("0", "1000"),
            }),
          ),
        ),
      { concurrency: 1, discard: true },
    ),
  ),
).pipe(Layer.provideMerge(appLayerOn(0)))

const digitCut = /[\d.,]…|…[\d.,]|\d\.\.\.|\.\.\.\d/

describe("the Metrics' bounds, names, copies and source with values that do not fit", () => {
  test("at 120x35 the Tree details read a histogram's rank buckets whole or compact", async () => {
    const { setup } = await showTree({ width: 120, height: 35, layer: appOf([[boundHistogram], [boundHistogram]]) })

    await AppSession.press(setup, "TAB")

    expect([
      Function.pipe(
        panel(setup, "Selected metric"),
        Array.map((line) => line.trim()),
        Array.filter((line) => /^p\d\d /.test(line)),
      ),
      digitCut.test(setup.captureCharFrame()),
    ]).toEqual([["p50  ≤ 1E30 bytes", "p95  ≤ 1E30 bytes", "p99  ≤ 1E30 bytes"], false])
  })

  test("at 80x24 the Tree summary reads a histogram's rank buckets whole or compact", async () => {
    const { setup } = await showTree({
      width: 80,
      height: 24,
      layer: appOf([[boundHistogram], [boundHistogram]]),
      ready: "rows 1–1 of 1",
    })

    expect([
      Array.filter(panel(setup, "Selected metric"), (line) => /^p\d\d /.test(line)),
      digitCut.test(setup.captureCharFrame()),
    ]).toEqual([
      [
        "p50 ≤ 1,000,000,000,000,000,000,000,000,000,000 bytes",
        "p95 ≤ 1,000,000,000,000,000,000,000,000,000,000 bytes",
        "p99 ≤ 1,000,000,000,000,000,000,000,000,000,000 bytes",
      ],
      false,
    ])
  })

  for (const [width, height, title] of [
    [120, 35, "bound · Histogram"],
    [80, 24, "bound"],
  ] as const) {
    test(`at ${width}x${height} Charts reads a histogram's buckets and ranks whole or compact`, async () => {
      const { setup } = await showCharts({
        width,
        height,
        layer: appOf([[boundHistogram], [boundHistogram]]),
        ready: title,
      })

      const lines = panel(setup, title)

      expect([
        Function.pipe(
          lines,
          Array.filter((line) => /^(≤ |\(|> |p\d\d )/.test(line.trim())),
          Array.map((line) => line.trim().replace(/ +[█▏▎▍▌▋▊▉]* *(\d+)$/, " $1")),
        ),
        digitCut.test(setup.captureCharFrame()),
      ]).toEqual([
        width === 80
          ? ["≤ 1E30 1", "(1E30, 1E31] 0", "> 1E31 0", "p50 ≤ 1E30 bytes · p95 ≤ 1E30 bytes", "p99 ≤ 1E30 bytes"]
          : ["≤ 1E30 1", "(1E30, 1E31] 0", "> 1E31 0", "p50 ≤ 1E30 bytes · p95 ≤ 1E30 bytes · p99 ≤ 1E30 bytes"],
        false,
      ])
    })
  }

  for (const [width, height] of [
    [160, 40],
    [120, 35],
    [80, 24],
  ] as const) {
    test(`at ${width}x${height} series whose tags hold separators or control characters read apart in the Tree`, async () => {
      const { setup } = await showTree({ width, height, layer: appOf([separatedTags]), ready: "rows 1–4 of 4" })

      expect(
        Function.pipe(
          panel(setup, "Metrics · Tree"),
          Array.filter((line) => line.includes("· C ")),
          Array.map((line) => line.trim().replace(/ {2,}1$/, "")),
        ),
      ).toEqual([
        '· C bell  route="/a\\u{9}"',
        '· C bell  route="/a\\u{7}"',
        "· C same  route=/a common=foo",
        '· C same  route="/a common=foo"',
      ])
    })
  }

  test("at 160x40 series whose tags hold separators or control characters read apart in Charts", async () => {
    const { setup } = await showCharts({ width: 160, height: 40, layer: appOf([separatedTags]) })

    expect(
      Function.pipe(
        panel(setup, "Metrics · sparkline per series"),
        Array.filter((line) => line.includes("route")),
        Array.map((line) => line.trim().replace(/ {2,}1$/, "")),
      ),
    ).toEqual([
      String.raw`C bell  route="/a\u{9}"`,
      String.raw`C bell  route="/a\u{7}"`,
      "C same  route=/a common=foo",
      'C same  route="/a common=foo"',
    ])
  })

  for (const [width, height] of [
    [120, 35],
    [80, 24],
  ] as const) {
    test(`at ${width}x${height} y on a summary quantile copies its value in full, however narrow the column`, async () => {
      const { setup, copies } = await showTree({
        width,
        height,
        layer: appOf([[preciseSummary]]),
        ready: "rows 1–1 of 1",
      })

      await AppSession.press(setup, "TAB")
      await AppSession.pressEach(setup, Array.replicate("j", 6))
      await AppSession.press(setup, "y")
      await copiesReach(setup, copies, 1)

      expect(Ref.getUnsafe(copies)).toEqual(["1,234,567,890,123,456,800,000,000,000,000 ms"])
    })
  }

  test("at 80x24 a populated Charts names its client in the History even when the header has no room for it", async () => {
    const { setup, scope } = await AppSession.mountSession(crowdedHeader, { width: 80, height: 24 })

    await AppSession.frameShowing(setup, "? help")
    await AppSession.press(setup, "s")

    const port = globalThis.Number(
      /server listening on :(\d+)/.exec(await AppSession.frameShowing(setup, "server listening on :"))?.[1],
    )

    await AppSession.inScope(
      scope,
      MetricsApp.connectMetricsApp(
        port,
        [MetricsApp.counter("alpha.requests", 1), MetricsApp.counter("alpha.errors", 2)],
        { name: "alpha-app" },
      ),
    )
    await AppSession.frameShowing(setup, "alpha-app · #1 · active")
    await AppSession.inScope(
      scope,
      MetricsApp.connectMetricsApp(port, [MetricsApp.gauge("beta.pool", 3)], { name: "beta-app" }),
    )
    await AppSession.frameShowing(setup, "○ beta-app")
    await AppSession.press(setup, "]")
    await AppSession.press(setup, "]")
    await AppSession.frameShowing(setup, "alpha.errors")
    await AppSession.press(setup, "v")
    await AppSession.frameShowing(setup, "client alpha-app")

    const first = [framed(setup)[0] ?? "", panel(setup, "History").join("\n")]

    await AppSession.press(setup, "j")
    await AppSession.frameShowing(setup, "┌─ alpha.requests ─")

    const moved = panel(setup, "History").join("\n")

    await AppSession.press(setup, "[")
    await AppSession.press(setup, "[")
    await AppSession.press(setup, "j")
    await AppSession.press(setup, "RETURN")
    await AppSession.frameShowing(setup, "▸ ● beta-app ")
    await AppSession.press(setup, "]")
    await AppSession.press(setup, "]")
    await AppSession.frameShowing(setup, "client beta-app")

    expect([
      first[0]?.includes("alpha-app"),
      first[1]?.includes("client alpha-app"),
      moved.includes("client alpha-app"),
      framed(setup)[0]?.includes("beta-app"),
      panel(setup, "History").join("\n").includes("client beta-app"),
      framed(setup)[0],
    ]).toEqual([false, true, true, false, true, expect.stringMatching(/ · 2 clients · 500 traces · 500 spans/)])
  })
})

describe("the Metrics' Tree acts on the keys of one read in the order they arrive", () => {
  test("j and j in one read select the third metric", async () => {
    const { setup, copies } = await showTree({ width: 120, height: 35 })

    await AppSession.pressInOneRead(setup, "jj")
    await AppSession.press(setup, "y")
    await copiesReach(setup, copies, 1)

    expect(Ref.getUnsafe(copies)).toEqual(["17.50 ms (mean)"])
  })

  test("l and j in one read on a collapsed histogram select its first detail", async () => {
    const { setup, copies } = await showTree({ width: 120, height: 35 })

    await AppSession.pressEach(setup, ["j", "j"])
    await AppSession.pressInOneRead(setup, "lj")
    await AppSession.press(setup, "y")
    await copiesReach(setup, copies, 1)

    expect(Ref.getUnsafe(copies)).toEqual(["8"])
  })

  test("j and y in one read copy the metric j moved to", async () => {
    const { setup, copies } = await showTree({ width: 120, height: 35 })

    await AppSession.pressInOneRead(setup, "jy")
    await copiesReach(setup, copies, 1)

    expect(Ref.getUnsafe(copies)).toEqual(["3"])
  })

  test("j, tab and j in one read move the details cursor of the metric j moved to", async () => {
    const { setup, copies } = await showTree({ width: 120, height: 35 })

    await AppSession.pressInOneRead(setup, "j\tj")
    await AppSession.press(setup, "y")
    await copiesReach(setup, copies, 1)
    await AppSession.press(setup, "k")
    await AppSession.press(setup, "y")
    await copiesReach(setup, copies, 2)

    expect(Ref.getUnsafe(copies)).toEqual(["3", "http.in_flight"])
  })

  test("], ], j and y in one read copy the metric j moved to in the Metrics that ] shows", async () => {
    const { setup, copies } = await showTree({ width: 120, height: 35 })

    await AppSession.pressEach(setup, ["[", "["])
    await AppSession.frameShowing(setup, "┌─ Clients ─")
    await AppSession.pressInOneRead(setup, "]]jy")
    await copiesReach(setup, copies, 1)

    expect(Ref.getUnsafe(copies)).toEqual(["3"])
  })
})

const detailsFooter = (setup: TestRendererSetup) => Array.last(panel(setup, "db.latency"))

const latency = appOf([
  [
    MetricsApp.observedHistogram(
      "latency",
      [
        [10, 2],
        [20, 7],
      ],
      { count: 7, sum: 35, min: 2, max: 14 },
    ),
  ],
])

const countCopied = " Copied Count of latency: 7"

const meanCopied = " Copied latency: 5.00 (mean)"

const idCopied = " Copied the ID of latency: latency"

type CopyCase = {
  readonly on: string
  readonly reach: ReadonlyArray<AppSession.Key>
  readonly shown: string
  readonly switched: string
  readonly settled: readonly [copy: string, notice: string]
  readonly switching: readonly [copies: ReadonlyArray<string>, notices: ReadonlyArray<string>]
}

const treeRow: CopyCase = {
  on: "the Tree's detail row",
  reach: [],
  shown: "Metrics · Tree",
  switched: "sparkline per series",
  settled: ["7", countCopied],
  switching: [
    ["7", "5.00 (mean)"],
    [countCopied, meanCopied],
  ],
}

const treeDetails: CopyCase = {
  on: "the Tree's details",
  reach: ["TAB"],
  shown: "Metrics · Tree",
  switched: "sparkline per series",
  settled: ["latency", idCopied],
  switching: [
    ["7", "5.00 (mean)"],
    [countCopied, meanCopied],
  ],
}

const chartsList: CopyCase = {
  on: "the Charts list",
  reach: ["v"],
  shown: "sparkline per series",
  switched: "Metrics · Tree",
  settled: ["5.00 (mean)", meanCopied],
  switching: [
    ["5.00 (mean)", "7"],
    [meanCopied, countCopied],
  ],
}

const chartsDetails: CopyCase = {
  on: "the Charts details",
  reach: ["v", "TAB"],
  shown: "sparkline per series",
  switched: "Metrics · Tree",
  settled: ["5.00 (mean)", meanCopied],
  switching: [
    ["5.00 (mean)", "latency"],
    [meanCopied, idCopied],
  ],
}

const copyCases = [treeRow, treeDetails, chartsList, chartsDetails]

const onLatencyCount = async (copyCase: CopyCase) => {
  const shownTree = await showTree({ width: 120, height: 35, layer: latency })

  await AppSession.pressInOneRead(shownTree.setup, "lj")
  await AppSession.frameShowing(shownTree.setup, "Count")
  await AppSession.pressEach(shownTree.setup, copyCase.reach)
  await AppSession.frameShowing(shownTree.setup, copyCase.shown)

  return shownTree
}

describe("y on the Metrics with a histogram's Count row selected", () => {
  for (const copyCase of copyCases) {
    test(`on ${copyCase.on} copies ${copyCase.settled[0]}`, async () => {
      const { setup, copies } = await onLatencyCount(copyCase)

      await AppSession.press(setup, "y")
      await AppSession.frameShowing(setup, "Copied")

      expect([Ref.getUnsafe(copies), AppSession.noticeRow(setup)]).toEqual([[copyCase.settled[0]], copyCase.settled[1]])
    })

    test(`v and y in one read on ${copyCase.on} copy from the view v leaves, and a later y from the view v shows`, async () => {
      const { setup, copies } = await onLatencyCount(copyCase)
      const [, [first = "", second = ""]] = copyCase.switching

      await AppSession.pressInOneRead(setup, "vy")
      await AppSession.frameShowing(setup, first)

      const notices = [AppSession.noticeRow(setup)]

      await AppSession.frameShowing(setup, copyCase.switched)
      await AppSession.press(setup, "y")
      await AppSession.frameShowing(setup, second)

      expect([Ref.getUnsafe(copies), [...notices, AppSession.noticeRow(setup)]]).toEqual([
        copyCase.switching[0],
        copyCase.switching[1],
      ])
    })
  }
})

describe("j in the same read as v scrolls the details of the Metrics view v leaves", () => {
  test("v and j with the Tree details focused scroll the Tree's details, not the Charts'", async () => {
    const { setup, copies } = await showTree({ width: 80, height: 24, layer: appOf(busyTail) })

    await AppSession.pressEach(setup, ["l", "j", "TAB"])
    await AppSession.pressInOneRead(setup, "vj")
    await AppSession.frameShowing(setup, "History")

    const maybeCharts = detailsFooter(setup)

    await AppSession.press(setup, "v", { shift: true })
    await AppSession.frameShowing(setup, "Metrics · Tree")
    await AppSession.press(setup, "y")
    await copiesReach(setup, copies, 1)

    expect([maybeCharts, Ref.getUnsafe(copies)]).toEqual([Option.some("↑ 4 above · ↓ 3 below"), ["172.84 (mean)"]])
  })

  test("v and j with the Charts details focused scroll the Charts' details, not the Tree's", async () => {
    const { setup, copies } = await showTree({ width: 80, height: 24, layer: appOf(busyTail) })

    await AppSession.pressEach(setup, ["l", "j", "v"])
    await AppSession.frameShowing(setup, "History")
    await AppSession.press(setup, "TAB")
    await AppSession.pressInOneRead(setup, "vj")
    await AppSession.frameShowing(setup, "Metrics · Tree")
    await AppSession.press(setup, "y")
    await copiesReach(setup, copies, 1)
    await AppSession.press(setup, "v")
    await AppSession.frameShowing(setup, "History")

    expect([Ref.getUnsafe(copies), detailsFooter(setup)]).toEqual([
      ["db.latency"],
      Option.some("↑ 6 above · ↓ 2 below"),
    ])
  })
})

describe("the Metrics' Charts list", () => {
  test("first shown after the Tree went down past its height and back, keeps the window the Tree's moves left it at", async () => {
    const { setup } = await showTree({ width: 80, height: 24, layer: appOf(manySeries), ready: "series.001" })

    await AppSession.pressEach(setup, Array.replicate("j", 8))
    await AppSession.pressEach(setup, ["k", "k"])
    await AppSession.press(setup, "v")
    await AppSession.frameShowing(setup, "┌─ series.007 ─")

    expect(titleOf(setup, "Metrics")).toBe("Metrics · rows 7–9 of 500 · ↑ 6 above · ↓ 491 below · selected 7")
  })
})

const treeBacklog = `${"jk".repeat(12)}\tjjjj\u001b[Z`

type OrderCase = {
  readonly from: CopyCase
  readonly keys: string
  readonly copies: ReadonlyArray<string>
  readonly notice: string
  readonly shown: string
}

const orderCases: ReadonlyArray<OrderCase> = [
  { from: treeRow, keys: "yvy", copies: ["7", "7"], notice: countCopied, shown: "sparkline per series" },
  {
    from: chartsList,
    keys: "yvy",
    copies: ["5.00 (mean)", "5.00 (mean)"],
    notice: meanCopied,
    shown: "Metrics · Tree",
  },
  {
    from: treeRow,
    keys: "yo",
    copies: ["7"],
    notice: " Metrics have no source location",
    shown: "Metrics · Tree",
  },
  { from: treeRow, keys: "oy", copies: ["7"], notice: countCopied, shown: "Metrics · Tree" },
]

describe("the Metrics' copies and reveals of one read reach the terminal in key order behind a backlog", () => {
  for (const { from, keys, copies: copied, notice, shown } of orderCases) {
    test(`${keys} on ${from.on}, after rounds of j, k and details scrolling in the same read, copy ${Array.join(copied, ", ")}`, async () => {
      const { setup, copies } = await onLatencyCount(from)

      await AppSession.pressInOneRead(setup, `${treeBacklog}${keys}`)
      await copiesReach(setup, copies, copied.length)
      await AppSession.frameShowing(setup, notice)
      await AppSession.frameShowing(setup, shown)

      expect([Ref.getUnsafe(copies), AppSession.noticeRow(setup)]).toEqual([copied, notice])
    })
  }
})

const tallied = appOf([
  Array.map(Array.range(1, 50), (index) =>
    MetricsApp.frequency(`f.${`${index}`.padStart(3, "0")}`, { a: index, b: index + 1000 }),
  ),
])

const burstRound = "jy\tyjjy\u001b[ZovojyV"

describe("the Metrics' copies and reveals of one large read reach the terminal in key order", () => {
  test("a backlog, then 240 row, details, empty and Charts copies and reveals across v and shift+v", async () => {
    const { setup, copies } = await showTree({ width: 80, height: 24, layer: tallied, ready: "f.001" })

    await AppSession.pressInOneRead(setup, `${treeBacklog}${burstRound.repeat(40)}`)
    await copiesReach(setup, copies, 119)
    await AppSession.frameShowing(setup, " Copied f.041: 1,082")
    await AppSession.frameShowing(setup, "Metrics · Tree")

    expect([
      Ref.getUnsafe(copies).length,
      copies.pipe(Ref.getUnsafe, Array.chunksOf(18), Array.map(Array.join(" "))),
      AppSession.noticeRow(setup),
    ]).toEqual([
      119,
      [
        "1 1,004 2 f.002 1,006 3 f.003 1,008 4 f.004 1,010 5 f.005 1,012 6 f.006 1,014 7",
        "f.007 1,016 8 f.008 1,018 9 f.009 1,020 10 f.010 1,022 11 f.011 1,024 12 f.012 1,026 13",
        "f.013 1,028 14 f.014 1,030 15 f.015 1,032 16 f.016 1,034 17 f.017 1,036 18 f.018 1,038 19",
        "f.019 1,040 20 f.020 1,042 21 f.021 1,044 22 f.022 1,046 23 f.023 1,048 24 f.024 1,050 25",
        "f.025 1,052 26 f.026 1,054 27 f.027 1,056 28 f.028 1,058 29 f.029 1,060 30 f.030 1,062 31",
        "f.031 1,064 32 f.032 1,066 33 f.033 1,068 34 f.034 1,070 35 f.035 1,072 36 f.036 1,074 37",
        "f.037 1,076 38 f.038 1,078 39 f.039 1,080 40 f.040 1,082",
      ],
      " Copied f.041: 1,082",
    ])
  }, 8000)
})

const maybeStress = await onDisk(Config.String("EFFTUI_STRESS").pipe(Config.option))

const talliedStress = appOf([
  Array.map(Array.range(1, 180), (index) =>
    MetricsApp.frequency(`f.${`${index}`.padStart(3, "0")}`, { a: index, b: index + 1000 }),
  ),
])

describe.skipIf(Option.isNone(maybeStress))(
  "with EFFTUI_STRESS set, the Metrics' copies and reveals of one 1,020-command read reach the terminal in key order",
  () => {
    test("a backlog, then 1,020 row, details, empty and Charts copies and reveals across v and shift+v", async () => {
      const { setup, copies } = await showTree({ width: 120, height: 35, layer: talliedStress, ready: "f.001" })

      await AppSession.pressInOneRead(setup, `${treeBacklog}${burstRound.repeat(170)}`)
      await copiesReach(setup, copies, 509)
      await AppSession.frameShowing(setup, " Copied f.171: 1,342")
      await AppSession.frameShowing(setup, "Metrics · Tree")

      expect([
        Ref.getUnsafe(copies).length,
        copies.pipe(Ref.getUnsafe, Array.chunksOf(18), Array.map(Array.join(" "))),
        AppSession.noticeRow(setup),
      ]).toEqual([
        509,
        [
          "1 1,004 2 f.002 1,006 3 f.003 1,008 4 f.004 1,010 5 f.005 1,012 6 f.006 1,014 7",
          "f.007 1,016 8 f.008 1,018 9 f.009 1,020 10 f.010 1,022 11 f.011 1,024 12 f.012 1,026 13",
          "f.013 1,028 14 f.014 1,030 15 f.015 1,032 16 f.016 1,034 17 f.017 1,036 18 f.018 1,038 19",
          "f.019 1,040 20 f.020 1,042 21 f.021 1,044 22 f.022 1,046 23 f.023 1,048 24 f.024 1,050 25",
          "f.025 1,052 26 f.026 1,054 27 f.027 1,056 28 f.028 1,058 29 f.029 1,060 30 f.030 1,062 31",
          "f.031 1,064 32 f.032 1,066 33 f.033 1,068 34 f.034 1,070 35 f.035 1,072 36 f.036 1,074 37",
          "f.037 1,076 38 f.038 1,078 39 f.039 1,080 40 f.040 1,082 41 f.041 1,084 42 f.042 1,086 43",
          "f.043 1,088 44 f.044 1,090 45 f.045 1,092 46 f.046 1,094 47 f.047 1,096 48 f.048 1,098 49",
          "f.049 1,100 50 f.050 1,102 51 f.051 1,104 52 f.052 1,106 53 f.053 1,108 54 f.054 1,110 55",
          "f.055 1,112 56 f.056 1,114 57 f.057 1,116 58 f.058 1,118 59 f.059 1,120 60 f.060 1,122 61",
          "f.061 1,124 62 f.062 1,126 63 f.063 1,128 64 f.064 1,130 65 f.065 1,132 66 f.066 1,134 67",
          "f.067 1,136 68 f.068 1,138 69 f.069 1,140 70 f.070 1,142 71 f.071 1,144 72 f.072 1,146 73",
          "f.073 1,148 74 f.074 1,150 75 f.075 1,152 76 f.076 1,154 77 f.077 1,156 78 f.078 1,158 79",
          "f.079 1,160 80 f.080 1,162 81 f.081 1,164 82 f.082 1,166 83 f.083 1,168 84 f.084 1,170 85",
          "f.085 1,172 86 f.086 1,174 87 f.087 1,176 88 f.088 1,178 89 f.089 1,180 90 f.090 1,182 91",
          "f.091 1,184 92 f.092 1,186 93 f.093 1,188 94 f.094 1,190 95 f.095 1,192 96 f.096 1,194 97",
          "f.097 1,196 98 f.098 1,198 99 f.099 1,200 100 f.100 1,202 101 f.101 1,204 102 f.102 1,206 103",
          "f.103 1,208 104 f.104 1,210 105 f.105 1,212 106 f.106 1,214 107 f.107 1,216 108 f.108 1,218 109",
          "f.109 1,220 110 f.110 1,222 111 f.111 1,224 112 f.112 1,226 113 f.113 1,228 114 f.114 1,230 115",
          "f.115 1,232 116 f.116 1,234 117 f.117 1,236 118 f.118 1,238 119 f.119 1,240 120 f.120 1,242 121",
          "f.121 1,244 122 f.122 1,246 123 f.123 1,248 124 f.124 1,250 125 f.125 1,252 126 f.126 1,254 127",
          "f.127 1,256 128 f.128 1,258 129 f.129 1,260 130 f.130 1,262 131 f.131 1,264 132 f.132 1,266 133",
          "f.133 1,268 134 f.134 1,270 135 f.135 1,272 136 f.136 1,274 137 f.137 1,276 138 f.138 1,278 139",
          "f.139 1,280 140 f.140 1,282 141 f.141 1,284 142 f.142 1,286 143 f.143 1,288 144 f.144 1,290 145",
          "f.145 1,292 146 f.146 1,294 147 f.147 1,296 148 f.148 1,298 149 f.149 1,300 150 f.150 1,302 151",
          "f.151 1,304 152 f.152 1,306 153 f.153 1,308 154 f.154 1,310 155 f.155 1,312 156 f.156 1,314 157",
          "f.157 1,316 158 f.158 1,318 159 f.159 1,320 160 f.160 1,322 161 f.161 1,324 162 f.162 1,326 163",
          "f.163 1,328 164 f.164 1,330 165 f.165 1,332 166 f.166 1,334 167 f.167 1,336 168 f.168 1,338 169",
          "f.169 1,340 170 f.170 1,342",
        ],
        " Copied f.171: 1,342",
      ])
    }, 90_000)
  },
)
