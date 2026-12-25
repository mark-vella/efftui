import { describe, expect, setDefaultTimeout, test } from "bun:test"
import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import type * as DevToolsSchema from "effect/devtools/DevToolsSchema"

import type { AppLayer } from "@efftui/app/runtime.ts"
import { terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import { appLayerOn } from "@efftui/testing/app-layer.ts"
import * as AppSession from "@efftui/testing/app-session.ts"
import { framedRows } from "@efftui/testing/frames.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as Fixtures from "@efftui/tracer/fixtures.ts"
import type { TestRendererSetup } from "@opentui/core/testing"

Duration.seconds(15).pipe(Duration.toMillis, setDefaultTimeout)

const requestParent = Fixtures.someParent(Fixtures.spanJson({ spanId: "request", name: "request" }))

const spans = [
  Fixtures.span({ spanId: "broken", name: "broken", status: Fixtures.failedBetween("0", "2000000", "boom") }),
  Fixtures.span({ spanId: "request", name: "request", status: Fixtures.succeededBetween("0", "10000000") }),
  Fixtures.span({
    spanId: "query-a",
    name: "db.query",
    status: Fixtures.succeededBetween("1000000", "4000000"),
    parent: requestParent,
  }),
  Fixtures.span({
    spanId: "query-b",
    name: "db.query",
    status: Fixtures.failedBetween("2000000", "6000000", "timeout"),
    parent: requestParent,
  }),
  Fixtures.span({ spanId: "query-c", name: "db.query", status: Fixtures.startedAt("8000000"), parent: requestParent }),
  Fixtures.span({ spanId: "render", name: "render", status: Fixtures.startedAt("7000000"), parent: requestParent }),
]

const tracing = (
  copies: Ref.Ref<ReadonlyArray<string>>,
  population: ReadonlyArray<DevToolsSchema.Span> = spans,
): AppLayer =>
  Layer.effectDiscard(
    SpanStore.use((store) =>
      Effect.forEach(population, (message) => store.ingest(Fixtures.reported(message)), {
        concurrency: 1,
        discard: true,
      }),
    ),
  ).pipe(Layer.provideMerge(appLayerOn(0, terminalRecordingLayer(copies))))

const frameRows = (setup: TestRendererSetup) => setup.captureCharFrame().split("\n")

const dataRows = (setup: TestRendererSetup) => framedRows(setup, "Operations · by span name")

const detailsRows = (setup: TestRendererSetup) => framedRows(setup, "Selected operation")

const showOperations = async (width: number, height: number) => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const setup = await AppSession.startSession(tracing(copies), { width, height })

  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "10.00ms")
  await AppSession.press(setup, "v")
  await AppSession.frameShowing(setup, "db.query")

  return { setup, copies }
}

const endedSpans = (name: string, durations: ReadonlyArray<number>) =>
  Array.map(durations, (nanos, index) =>
    Fixtures.span({
      spanId: `${name}-${index}`,
      traceId: `${name}-${index}`,
      name,
      status: Fixtures.succeededBetween(`${index * 1_000_000}`, `${index * 1_000_000 + nanos}`),
    }),
  )

const showPopulation = async (
  population: ReadonlyArray<DevToolsSchema.Span>,
  name: string,
  width = 160,
  height = 40,
) => {
  const setup = await AppSession.startSession(tracing(Ref.makeUnsafe<ReadonlyArray<string>>([]), population), {
    width,
    height,
  })

  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, name)
  await AppSession.press(setup, "v")
  await AppSession.frameShowing(setup, "Selected operation")

  return setup
}

const groupRows = (setup: TestRendererSetup, heading: string) => {
  const rows = detailsRows(setup)
  const start = rows.indexOf(heading) + 1

  return Function.pipe(
    rows,
    Array.drop(start),
    Array.takeWhile((row) => row !== ""),
  )
}

const populations = [
  {
    estimate: "bucket bounds marked ≤",
    name: "db.query",
    population: endedSpans(
      "db.query",
      Array.makeBy(20, (index) => (index + 1) * 1_000_000),
    ),
    summary: "1 name · 20 spans · by total ▼ · p50/p95 ≤ bound, err% of ended",
    latency: [
      "p50    ≤10.0ms",
      "p95    ≤20.0ms",
      "p99    = max 20.0ms (n < 100)",
      "min    1.00ms",
      "max    20.0ms",
      "≤ log-bucket bound, 0–7% high",
    ],
    estimator: [
      "Nearest rank over log buckets",
      "with 40 buckets per decade.",
      "A ≤ bound is a bucket's top,",
      "cut to max and rounded up.",
      "Spans count once they end.",
    ],
  },
  {
    estimate: "the open last bucket's lower edge, marked >",
    name: "export",
    population: endedSpans(
      "export",
      Array.makeBy(120, () => 1_000_000_000_000),
    ),
    summary: "1 name · 120 spans · by total ▼ · p50/p95 > open, err% of ended",
    latency: [
      "p50    >944s",
      "p95    >944s",
      "p99    >944s",
      "min    1000s",
      "max    1000s",
      "> lower bound, no % guarantee",
    ],
    estimator: [
      "Nearest rank over log buckets",
      "with 40 buckets per decade.",
      "A ≤ bound is a bucket's top,",
      "cut to max and rounded up.",
      "A > bound is the lower edge",
      "of the open last bucket.",
      "Spans count once they end.",
    ],
  },
  {
    estimate: "the exact maximum, since n is small",
    name: "boot",
    population: endedSpans("boot", [5_000_000]),
    summary: "1 name · 1 span · by total ▼ · p50/p95 = max, err% of ended",
    latency: [
      "p50    = max 5.00ms (n < 2)",
      "p95    = max 5.00ms (n < 20)",
      "p99    = max 5.00ms (n < 100)",
      "min    5.00ms",
      "max    5.00ms",
    ],
    estimator: [
      "Nearest rank over log buckets",
      "with 40 buckets per decade.",
      "A ≤ bound is a bucket's top,",
      "cut to max and rounded up.",
      "Spans count once they end.",
    ],
  },
]

describe("the Operations summary and details name only the estimates the quantiles show", () => {
  for (const { estimate, name, population, summary, latency, estimator } of populations) {
    test(`when p50 and p95 are ${estimate}`, async () => {
      const setup = await showPopulation(population, name)

      expect([
        dataRows(setup)[0],
        groupRows(setup, "Latency · retained ended spans"),
        groupRows(setup, "How these are estimated"),
      ]).toEqual([summary, latency, estimator])
    })
  }

  test("at 80 x 24 a summary naming all three forms stays whole", async () => {
    const setup = await showPopulation(
      [...spans, ...endedSpans("export", [1_000_000_000_000, 1_000_000_000_000, 1_000_000_000_000])],
      "export",
      80,
      24,
    )

    expect(dataRows(setup)[0]).toBe("5 names · 9 spans · by total ▼ · p50/p95 ≤ bound, > open, = max, err% of ended")
  })
})

test("at 160 x 40 the table fills the left with every column and a bar, and Selected operation sits beside it", async () => {
  const { setup } = await showOperations(160, 40)

  expect(Array.take(dataRows(setup), 8)).toEqual([
    "4 names · 6 spans · by total ▼ · p50/p95 ≤ bound, = max, err% of ended",
    "",
    "name          count err%     p50     p95  total   self    max running",
    "request           1   0%  10.0ms  10.0ms 10.0ms 2.00ms 10.0ms       0 █████████████████████████████",
    "db.query          3  50% ≤3.17ms  4.00ms 7.00ms 7.00ms 4.00ms       1 ████████████████████▎",
    "broken            1 100%  2.00ms  2.00ms 2.00ms 2.00ms 2.00ms       0 █████▊",
    "render            1    –       –       –      –      –      –       1",
    "",
  ])
  expect(dataRows(setup).at(-1)).toBe("rows 1–4 of 4 · selected 1")
  expect(Array.take(detailsRows(setup), 4)).toEqual([
    "request",
    "1 ended · 0 failed (0% of ended) · 0 running",
    "",
    "Latency · retained ended spans",
  ])
})

test("at 80 x 24 the table keeps every column above, and a summary of the selected operation fits below", async () => {
  const { setup } = await showOperations(80, 24)

  await AppSession.press(setup, "j")

  expect([dataRows(setup), detailsRows(setup)]).toEqual([
    [
      "4 names · 6 spans · by total ▼ · p50/p95 ≤ bound, = max, err% of ended",
      "name          count err%     p50     p95  total   self    max running",
      "request           1   0%  10.0ms  10.0ms 10.0ms 2.00ms 10.0ms       0 ████████",
      "db.query          3  50% ≤3.17ms  4.00ms 7.00ms 7.00ms 4.00ms       1 █████▋",
      "broken            1 100%  2.00ms  2.00ms 2.00ms 2.00ms 2.00ms       0 █▋",
      "render            1    –       –       –      –      –      –       1",
      "",
      "",
      "rows 1–4 of 4 · selected 2",
    ],
    [
      "db.query",
      "2 ended · 1 failed (50% of ended) · 1 running",
      "p50 ≤3.17ms · p95 = max 4.00ms · p99 = max 4.00ms",
      "min 3.00ms · max 4.00ms · total 7.00ms",
      "ended spans, all retained traces · ≤: at most 7% high",
      "",
    ],
  ])
})

test("the selected operation's details mark bucket bounds with ≤ and say when a quantile is the maximum because n is small", async () => {
  const { setup } = await showOperations(160, 40)

  await AppSession.press(setup, "j")

  expect(Function.pipe(detailsRows(setup), Array.drop(3), Array.take(7))).toEqual([
    "Latency · retained ended spans",
    "p50    ≤3.17ms",
    "p95    = max 4.00ms (n < 20)",
    "p99    = max 4.00ms (n < 100)",
    "min    3.00ms",
    "max    4.00ms",
    "≤ log-bucket bound, 0–7% high",
  ])
})

test("at 120 x 35 the selected operation's details read the ≤ bound's accuracy and how the estimate is made in full", async () => {
  const { setup } = await showOperations(120, 35)

  await AppSession.press(setup, "j")

  const rows = detailsRows(setup)
  const estimated = rows.indexOf("How these are estimated")

  expect([
    Array.filter(rows, (row) => row.startsWith("≤ log-bucket")),
    rows.slice(estimated + 1, estimated + 6),
  ]).toEqual([
    ["≤ log-bucket bound, 0–7% high"],
    [
      "Nearest rank over log buckets",
      "with 40 buckets per decade.",
      "A ≤ bound is a bucket's top,",
      "cut to max and rounded up.",
      "Spans count once they end.",
    ],
  ])
})

test("tab focuses the details, where j scrolls them without moving the selected row, and shift+tab goes back", async () => {
  const { setup } = await showOperations(80, 24)

  await AppSession.press(setup, "j")
  await AppSession.press(setup, "TAB")

  const full = detailsRows(setup)

  await AppSession.press(setup, "j")
  await AppSession.press(setup, "j")

  const scrolled = detailsRows(setup)

  await AppSession.press(setup, "TAB", { shift: true })
  await AppSession.press(setup, "y")
  await AppSession.frameShowing(setup, "Copied")

  expect([full[2], scrolled[0], AppSession.noticeRow(setup)?.startsWith(" Copied the db.query row")]).toEqual([
    "",
    "",
    true,
  ])
  expect(scrolled).toContain("Latency · retained ended spans")
})

test("s steps the sort through the shown columns to the name, and shift+s reverses it", async () => {
  const { setup } = await showOperations(80, 24)
  const sortLabel = () => dataRows(setup)[0]?.split(" · ")[2]

  await AppSession.press(setup, "s")

  const bySelf = sortLabel()

  await AppSession.pressEach(setup, Array.replicate("s", 3))

  const byName = Array.take(dataRows(setup), 6)

  await AppSession.press(setup, "s", { shift: true })

  expect([bySelf, byName, sortLabel(), dataRows(setup)[2]]).toEqual([
    "by self ▼",
    [
      "4 names · 6 spans · by name ▲ · p50/p95 ≤ bound, = max, err% of ended",
      "name          count err%     p50     p95  total   self    max running",
      "broken            1 100%  2.00ms  2.00ms 2.00ms 2.00ms 2.00ms       0 █▋",
      "db.query          3  50% ≤3.17ms  4.00ms 7.00ms 7.00ms 4.00ms       1 █████▋",
      "render            1    –       –       –      –      –      –       1",
      "request           1   0%  10.0ms  10.0ms 10.0ms 2.00ms 10.0ms       0 ████████",
    ],
    "by name ▼",
    "request           1   0%  10.0ms  10.0ms 10.0ms 2.00ms 10.0ms       0 ████████",
  ])
})

test("j moves to the next row and y copies that row as text, ended, failed, p99 and min included", async () => {
  const { setup, copies } = await showOperations(160, 40)

  await AppSession.press(setup, "j")
  await AppSession.press(setup, "y")
  await AppSession.frameShowing(setup, "Copied")

  expect(Ref.getUnsafe(copies)).toEqual([
    "db.query  count 3  ended 2  failed 1  err% 50%  p50 ≤3.17ms  p95 4.00ms  p99 4.00ms  min 3.00ms  max 4.00ms  total 7.00ms  self 7.00ms  running 1",
  ])
})

test("o says a row has no one source location, since it stands for every span of its name", async () => {
  const { setup } = await showOperations(160, 40)

  await AppSession.press(setup, "o")
  await AppSession.frameShowing(setup, "request stands for every span")

  expect(AppSession.noticeRow(setup)).toBe(
    " request stands for every span of that name, so it has no one source location",
  )
})

test("with no spans the table says so and the details have nothing selected", async () => {
  const { setup } = await showOperations(160, 40)

  await AppSession.press(setup, "r")
  await AppSession.frameShowing(setup, "No spans yet.")

  expect([Array.take(dataRows(setup), 3), detailsRows(setup)[0]]).toEqual([
    ["0 names · 0 spans · by total ▼ · err% of ended", "", "No spans yet."],
    "No span names yet.",
  ])
})

test("the status line offers the view switch and the sort keys, and shift+v goes back to the tree", async () => {
  const { setup } = await showOperations(160, 40)
  const operationsHints = AppSession.statusRow(setup)

  await AppSession.press(setup, "v", { shift: true })

  expect([operationsHints, frameRows(setup)[4]]).toEqual([
    " q quit  ? help  ctrl+x menu  v view  j/k select  s/shift+s sort  r reset  y copy  o location  tab/shift+tab pane  [/] section",
    expect.stringContaining("┌─ Tree · newest first ─"),
  ])
})

test("the Tracer tree's keys do nothing while Operations is shown", async () => {
  const { setup } = await showOperations(160, 40)

  await AppSession.press(setup, "l")
  await AppSession.press(setup, "space")
  await AppSession.press(setup, "v", { shift: true })
  await AppSession.frameShowing(setup, "Tree · newest first")

  const treeAfterOperations = framedRows(setup, "Tree · newest first")[3]

  await AppSession.press(setup, "l")

  expect([treeAfterOperations, framedRows(setup, "Tree · newest first")[3]]).toEqual([
    expect.stringMatching(/^▸ request +10\.00ms +OK$/),
    expect.stringMatching(/^▾ request +10\.00ms +OK$/),
  ])
})

test("a section with one view reads only view in its header and offers no view switch", async () => {
  const { setup } = await showOperations(160, 40)

  await AppSession.press(setup, "[")
  await AppSession.frameShowing(setup, "┌─ Clients ─")

  expect([frameRows(setup)[2]?.trimEnd(), AppSession.statusRow(setup)]).toEqual([
    expect.stringMatching(/^ {3}List +only view$/),
    " q quit  ? help  ctrl+x menu  j/k select  s start/stop  enter activate  y copy  o location  tab/shift+tab pane  [/] section",
  ])
})
