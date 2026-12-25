import { expect, setDefaultTimeout, test } from "bun:test"
import * as Array from "effect/Array"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"

import type { AppLayer } from "@efftui/app/runtime.ts"
import { terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import { appConfigTestLayer, appLayerWith } from "@efftui/testing/app-layer.ts"
import * as AppSession from "@efftui/testing/app-session.ts"
import { framedRows } from "@efftui/testing/frames.ts"
import { builtInThemes } from "@efftui/theme/catalog.ts"
import type { BuiltInThemeId } from "@efftui/theme/catalog.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import type * as SpanTree from "@efftui/tracer/SpanTree.ts"
import * as Fixtures from "@efftui/tracer/fixtures.ts"
import { RGBA } from "@opentui/core"
import type { TestRendererSetup } from "@opentui/core/testing"

Duration.seconds(15).pipe(Duration.toMillis, setDefaultTimeout)

const ms = (millis: number) => `${millis * 1_000_000}`

const endingAt = (name: string, spans: { readonly count: number; readonly end: number; readonly took: number }) =>
  Array.makeBy(spans.count, (index) =>
    Fixtures.span({
      spanId: `${name}-${spans.end}-${index}`,
      name,
      status: Fixtures.succeededBetween(ms(spans.end - spans.took), ms(spans.end)),
    }),
  )

const spans = [
  ...endingAt("cache.hit", { count: 4, end: 101, took: 1 }),
  ...endingAt("cache.miss", { count: 1, end: 101, took: 1 }),
  ...endingAt("cache.hit", { count: 1, end: 201, took: 1 }),
  ...endingAt("db.query", { count: 3, end: 205, took: 40 }),
  ...endingAt("db.query", { count: 2, end: 305, took: 40 }),
  ...endingAt("render", { count: 1, end: 405, took: 300 }),
]

const tracing = (
  copies: Ref.Ref<ReadonlyArray<string>>,
  theme: BuiltInThemeId,
  traced: ReadonlyArray<SpanTree.Telemetry>,
): AppLayer =>
  Layer.effectDiscard(
    SpanStore.use((store) =>
      Effect.forEach(traced, (message) => store.ingest(Fixtures.reported(message)), { concurrency: 1, discard: true }),
    ),
  ).pipe(
    Layer.provideMerge(
      appLayerWith(appConfigTestLayer({ theme, server: { port: 0 } }), terminalRecordingLayer(copies)),
    ),
  )

const frameRows = (setup: TestRendererSetup) => setup.captureCharFrame().split("\n")

const chartRows = (setup: TestRendererSetup) => framedRows(setup, "Heatmap · duration over time")

const detailsRows = (setup: TestRendererSetup) => framedRows(setup, "Selected cell")

const textOf = (cells: ReadonlyArray<{ readonly char: string }>) =>
  Function.pipe(
    cells,
    Array.map((drawn) => drawn.char),
    Array.join(""),
  )

const cellRightOf = (setup: TestRendererSetup, label: string, column: number) => {
  const rows = Array.map(setup.captureSpans().lines, (line) =>
    Array.flatMap(line.spans, (drawn) =>
      Array.map(drawn.text.split(""), (char) => ({ char, fg: drawn.fg.toInts(), bg: drawn.bg.toInts() })),
    ),
  )

  return Function.pipe(
    rows,
    Array.findFirst((cells) => textOf(cells).includes(`${label}┤`)),
    Option.flatMap((cells) => Array.get(cells, textOf(cells).indexOf(`${label}┤`) + label.length + 1 + column)),
  )
}

const accentCells = (setup: TestRendererSetup, accent: ReturnType<typeof rgbaOf>) =>
  Array.flatMap(setup.captureSpans().lines, (line) => {
    const text = Function.pipe(
      line.spans,
      Array.map((drawn) => drawn.text),
      Array.join(""),
    )

    const band = /([^\s│]+)┤/.exec(text)?.[1] ?? ""

    return Function.pipe(
      line.spans,
      Array.filter((drawn) => Equal.equals(drawn.bg.toInts(), accent) && text.includes("┤")),
      Array.map((drawn) => ({ band, char: drawn.text, fg: drawn.fg.toInts() })),
    )
  })

const rgbaOf = (hex: string) => RGBA.fromHex(hex).toInts()

const showHeatmap = async (
  width: number,
  height: number,
  theme: BuiltInThemeId = "tokyo-night",
  traced: ReadonlyArray<SpanTree.Telemetry> = spans,
) => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const setup = await AppSession.startSession(tracing(copies, theme, traced), { width, height })

  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "300.00ms")
  await AppSession.press(setup, "v")
  await AppSession.press(setup, "v")
  await AppSession.frameShowing(setup, "Span names in this cell")

  return { setup, copies }
}

const showNarrowHeatmap = async (traced: ReadonlyArray<SpanTree.Telemetry> = spans) => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const setup = await AppSession.startSession(tracing(copies, "tokyo-night", traced), { width: 80, height: 24 })

  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "300.00ms")
  await AppSession.press(setup, "v")
  await AppSession.press(setup, "v")
  await AppSession.frameShowing(setup, "before the newest span")

  return { setup, copies }
}

test("at 80 x 24 the second v shows durations up the left, time along the bottom, a glyph per cell by its count, and the busiest cell below", async () => {
  const { setup } = await showNarrowHeatmap()

  expect([chartRows(setup), detailsRows(setup)]).toEqual([
    [
      "all spans · 12 ended spans · rows are duration bands (lower, upper]",
      " 3.17s┤",
      " 1.00s┤",
      " 317ms┤                                                                      ▒",
      " 100ms┤                              █                   ▓",
      "31.7ms┤",
      "10.0ms┤",
      "3.17ms┤",
      "1.00ms┤                             ▒",
      " 317µs┤",
      " 100µs┤",
      "      └▏-350ms   ▏-300ms   ▏-250ms   ▏-200ms   ▏-150ms   ▏-100ms   ▏-50ms    ▏",
    ],
    ["> 316µs and ≤ 1.00ms · 5 spans", "ended 305ms to 300ms before the newest span", "cache.hit 4  cache.miss 1"],
  ])
})

test("at 160 x 40 the chart fills the left, and Selected cell beside it lists the names and how to read the grid", async () => {
  const { setup } = await showHeatmap(160, 40)

  expect([
    Array.take(chartRows(setup), 2),
    Array.takeRight(chartRows(setup), 3),
    detailsRows(setup).slice(0, 13),
  ]).toEqual([
    ["all spans · 12 ended spans · rows are duration bands (lower, upper]", ""],
    ["", "> 794µs and ≤ 1.00ms  ended 305ms to 301ms before the newest span  5 spans", "cache.hit 4  cache.miss 1"],
    [
      "> 794µs and ≤ 1.00ms · 5 spans",
      "ended 305ms to 301ms before the newest span",
      "",
      "Span names in this cell",
      "cache.hit   4",
      "cache.miss  1",
      "",
      "Reading the grid",
      "Columns: end time, newest right",
      "Rows: duration, slowest at top",
      "░▒▓█ log density; █ = busiest",
      "busiest cell holds 5 spans · g, home jumps to it",
      "",
    ],
  ])
})

test("at 120 x 35 Selected cell reads how to read the grid, its log density scale included, in full", async () => {
  const { setup } = await showHeatmap(120, 35)

  const rows = detailsRows(setup)
  const reading = rows.indexOf("Reading the grid")

  expect(rows.slice(reading + 1, reading + 4)).toEqual([
    "Columns: end time, newest right",
    "Rows: duration, slowest at top",
    "░▒▓█ log density; █ = busiest",
  ])
})

test.each<BuiltInThemeId>(["tokyo-night", "github-light"])(
  "in the %s theme the cursor starts on the busiest cell, drawn solid in the accent beside the density glyphs",
  async (theme) => {
    const { setup } = await showHeatmap(160, 40, theme)
    const { accent, background, primary } = builtInThemes[theme].palette

    expect([accentCells(setup, rgbaOf(accent)), cellRightOf(setup, "50.2ms", 41)]).toEqual([
      [{ band: "1.00ms", char: " ", fg: rgbaOf(background) }],
      Option.some({ char: "█", fg: rgbaOf(primary), bg: rgbaOf(background) }),
    ])
  },
)

test("l and k move the cursor to later and slower cells, and the details follow", async () => {
  const { setup } = await showNarrowHeatmap()

  await AppSession.pressEach(setup, Array.replicate("l", 20))

  const later = detailsRows(setup)

  await AppSession.pressEach(setup, Array.replicate("k", 4))

  await AppSession.press(setup, "l")

  expect([later, detailsRows(setup)]).toEqual([
    ["> 316µs and ≤ 1.00ms · 1 span", "ended 205ms to 200ms before the newest span", "cache.hit 1"],
    ["> 31.6ms and ≤ 100ms · 3 spans", "ended 200ms to 195ms before the newest span", "db.query 3"],
  ])
})

test("tab focuses the details, where j scrolls them and the cursor cell stays put", async () => {
  const { setup } = await showNarrowHeatmap()

  await AppSession.press(setup, "TAB")

  const focused = detailsRows(setup)

  await AppSession.press(setup, "j")
  await AppSession.press(setup, "j")

  expect([focused[0], detailsRows(setup)]).toEqual([
    "> 316µs and ≤ 1.00ms · 5 spans",
    ["", "Span names in this cell", "cache.hit   4"],
  ])
})

test("scrolled details start from the top once later spans take the busiest cell's place, and stay put as that cell fills", async () => {
  const later = Deferred.makeUnsafe<void>()
  const more = Deferred.makeUnsafe<void>()

  const arriving = Layer.effectDiscard(
    SpanStore.use((store) =>
      Effect.forkScoped(
        later.pipe(
          Deferred.await,
          Effect.andThen(
            Effect.forEach(
              endingAt("beta", { count: 2, end: 100, took: 1 }),
              (message) => store.ingest(Fixtures.reported(message)),
              {
                concurrency: 1,
                discard: true,
              },
            ),
          ),
          Effect.andThen(Deferred.await(more)),
          Effect.andThen(
            store.ingest(
              Fixtures.reported(
                Fixtures.span({
                  spanId: "beta-last",
                  name: "beta",
                  status: Fixtures.succeededBetween(ms(99), ms(100)),
                }),
              ),
            ),
          ),
        ),
      ),
    ),
  )

  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])

  const setup = await AppSession.startSession(
    arriving.pipe(Layer.provideMerge(tracing(copies, "tokyo-night", endingAt("alpha", { count: 1, end: 1, took: 1 })))),
    { width: 80, height: 24 },
  )

  await AppSession.press(setup, "]")
  await AppSession.press(setup, "v")
  await AppSession.press(setup, "v")
  await AppSession.frameShowing(setup, "ended with the newest span")
  await AppSession.press(setup, "TAB")
  await AppSession.press(setup, "j")
  await AppSession.press(setup, "j")

  const scrolled = detailsRows(setup)

  Deferred.doneUnsafe(later, Effect.void)
  await AppSession.frameShowing(setup, "3 ended spans")

  const replaced = detailsRows(setup)

  await AppSession.press(setup, "j")
  await AppSession.press(setup, "j")
  Deferred.doneUnsafe(more, Effect.void)
  await AppSession.frameShowing(setup, "4 ended spans")

  expect([scrolled, replaced, detailsRows(setup)]).toEqual([
    ["", "Span names in this cell", "alpha  1"],
    ["> 944µs and ≤ 1.00ms · 2 spans", "ended 1.00ms to 0ns before the newest span", ""],
    ["", "Span names in this cell", "beta  3"],
  ])
})

test("y copies the cell's summary, and o says a cell has no one source location", async () => {
  const { setup, copies } = await showHeatmap(160, 40)

  await AppSession.press(setup, "y")
  await AppSession.frameShowing(setup, "Copied")

  const copied = Ref.getUnsafe(copies)

  await AppSession.press(setup, "o")
  await AppSession.frameShowing(setup, "A heatmap cell stands")

  expect([copied, AppSession.noticeRow(setup)]).toEqual([
    [
      "> 794µs and ≤ 1.00ms, ended 1970-01-01T00:00:00.100Z to 1970-01-01T00:00:00.104Z, 5 spans: cache.hit 4, cache.miss 1",
    ],
    " A heatmap cell stands for every span that ended in it, so it has no one source location",
  ])
})

test("n counts only the most frequent name, then the next, shift+n steps back, and the summary says how many of the ended spans count", async () => {
  const { setup } = await showNarrowHeatmap()
  const filterRows = () => [chartRows(setup)[0], ...Array.take(detailsRows(setup), 1)]

  await AppSession.press(setup, "n")

  const cacheHits = filterRows()

  await AppSession.press(setup, "n")

  const queries = filterRows()

  await AppSession.press(setup, "n", { shift: true })
  await AppSession.press(setup, "n", { shift: true })

  expect([cacheHits, queries, filterRows()]).toEqual([
    ["only cache.hit · 5 of 12 ended spans · rows are duration bands (lower, upper]", "> 316µs and ≤ 1.00ms · 4 spans"],
    ["only db.query · 5 of 12 ended spans · rows are duration bands (lower, upper]", "> 31.6ms and ≤ 100ms · 3 spans"],
    ["all spans · 12 ended spans · rows are duration bands (lower, upper]", "> 316µs and ≤ 1.00ms · 5 spans"],
  ])
})

test("a cell with more names than the list shows names the rest as +N more", async () => {
  const crowded = Array.flatMap(Array.range(1, 10), (index) =>
    endingAt(`name-${index}`, { count: 1, end: 101, took: 1 }),
  )

  const { setup } = await showHeatmap(160, 40, "tokyo-night", [...spans, ...crowded])

  expect(Function.pipe(detailsRows(setup), Array.drop(3), Array.take(11))).toEqual([
    "Span names in this cell",
    "cache.hit   4",
    "cache.miss  1",
    "name-1      1",
    "name-10     1",
    "name-2      1",
    "name-3      1",
    "name-4      1",
    "name-5      1",
    "+4 more",
    "",
  ])
})

test("remapped busiest keys show in the details hint", async () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])

  const ingestSpans = SpanStore.use((store) =>
    Effect.forEach(spans, (message) => store.ingest(Fixtures.reported(message)), { concurrency: 1, discard: true }),
  )

  const app = appLayerWith(
    appConfigTestLayer({ theme: "tokyo-night", server: { port: 0 }, keybinds: { heatmap_busiest: "b" } }),
    terminalRecordingLayer(copies),
  )

  const setup = await AppSession.startSession(ingestSpans.pipe(Layer.effectDiscard, Layer.provideMerge(app)), {
    width: 160,
    height: 40,
  })

  await AppSession.press(setup, "]")
  await AppSession.press(setup, "v")
  await AppSession.press(setup, "v")
  await AppSession.frameShowing(setup, "busiest cell holds")

  expect(detailsRows(setup)).toContain("busiest cell holds 5 spans · b jumps to it")
})

test("the status line offers the cursor and name keys, and v wraps back to the tree", async () => {
  const { setup } = await showHeatmap(160, 40)
  const heatmapHints = AppSession.statusRow(setup)

  await AppSession.press(setup, "v")
  await AppSession.press(setup, "v")
  await AppSession.press(setup, "v")

  expect([heatmapHints, frameRows(setup)[4]]).toEqual([
    " q quit  ? help  ctrl+x menu  v view  h/j/k/l select  n/shift+n name  r reset  y copy  o location  tab/shift+tab pane  [/] section",
    expect.stringContaining("┌─ Tree · newest first ─"),
  ])
})
