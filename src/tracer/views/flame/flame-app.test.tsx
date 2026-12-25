import { describe, expect, setDefaultTimeout, test } from "bun:test"
import * as Array from "effect/Array"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"

import type { AppLayer } from "@efftui/app/runtime.ts"
import { terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import { appConfigTestLayer, appLayerOn, appLayerWith } from "@efftui/testing/app-layer.ts"
import { frameShowing, noticeRow, press, pressEach, startSession, statusRow } from "@efftui/testing/app-session.ts"
import { framedRows } from "@efftui/testing/frames.ts"
import { showWaterfall } from "@efftui/testing/populated-app.ts"
import { builtInThemes } from "@efftui/theme/catalog.ts"
import { contrast } from "@efftui/theme/contrast.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import type * as SpanTree from "@efftui/tracer/SpanTree.ts"
import {
  failedBetween,
  noParent,
  reported,
  someParent,
  span,
  spanJson,
  spansBeyondAnyNumber,
  startedAt,
  succeededBetween,
} from "@efftui/tracer/fixtures.ts"
import { RGBA } from "@opentui/core"
import type { TestRendererSetup } from "@opentui/core/testing"

Duration.seconds(15).pipe(Duration.toMillis, setDefaultTimeout)

const childOf = (parentId: string) => someParent(spanJson({ spanId: parentId, name: "request" }))

const spans = [
  span({ spanId: "first", name: "request", status: succeededBetween("0", "10000000") }),
  span({
    spanId: "first-query",
    name: "db.query",
    status: succeededBetween("1000000", "4000000"),
    parent: childOf("first"),
  }),
  span({
    spanId: "first-render",
    name: "render",
    status: succeededBetween("5000000", "9000000"),
    parent: childOf("first"),
  }),
  span({ spanId: "second", name: "request", status: succeededBetween("20000000", "26000000") }),
  span({
    spanId: "second-query",
    name: "db.query",
    status: failedBetween("21000000", "23000000", "timeout"),
    parent: childOf("second"),
  }),
  span({ spanId: "poll", name: "poll", status: succeededBetween("30000000", "32000000") }),
]

const tracing = (
  copies: Ref.Ref<ReadonlyArray<string>>,
  ingested: ReadonlyArray<SpanTree.Telemetry> = spans,
  app: AppLayer = appLayerOn(0, terminalRecordingLayer(copies)),
): AppLayer =>
  Layer.effectDiscard(
    SpanStore.use((store) =>
      Effect.forEach(ingested, (message) => store.ingest(reported(message)), { concurrency: 1, discard: true }),
    ),
  ).pipe(Layer.provideMerge(app))

const thirdRequest = [
  span({ spanId: "third", name: "request", status: succeededBetween("40000000", "60000000") }),
  span({
    spanId: "third-render",
    name: "render",
    status: succeededBetween("41000000", "59000000"),
    parent: childOf("third"),
  }),
]

const tracingThen = (arrives: Deferred.Deferred<void>, later: ReadonlyArray<SpanTree.Telemetry>): AppLayer =>
  Layer.effectDiscard(
    SpanStore.use((store) =>
      Effect.forkScoped(
        arrives.pipe(
          Deferred.await,
          Effect.andThen(
            Effect.forEach(later, (message) => store.ingest(reported(message)), { concurrency: 1, discard: true }),
          ),
        ),
      ),
    ),
  ).pipe(Layer.provideMerge(tracing(Ref.makeUnsafe<ReadonlyArray<string>>([]))))

const graph = (setup: TestRendererSetup) => Array.filter(framedRows(setup, title(setup)), (row) => row !== "")

const title = (setup: TestRendererSetup) =>
  Array.findFirst(setup.captureCharFrame().split("\n"), (row) => row.startsWith("┌─ Flame · ")).pipe(
    Option.map((row) => row.slice(3).replace(/ ─+┐$/, "")),
    Option.getOrElse(() => "Flame"),
  )

const details = (setup: TestRendererSetup) => framedRows(setup, "Selected path · aggregate")

const compact = (rows: ReadonlyArray<string>) => Array.map(rows, (row) => row.replaceAll(/(\S) {2,}/g, "$1  "))

const borderColors = (setup: TestRendererSetup) =>
  Array.flatMap(setup.captureSpans().lines, (line) =>
    Array.flatMap(line.spans, (drawn) => (drawn.text.startsWith("┌") ? [drawn.fg.toInts()] : [])),
  )

type Rgba = ReturnType<RGBA["toInts"]>

const accent: Rgba = [122, 162, 247, 255]

const idle: Rgba = [54, 57, 77, 255]

const showFlame = async (width: number, height: number, layer?: AppLayer) => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const setup = await startSession(layer ?? tracing(copies), { width, height })

  await showWaterfall(setup)
  await frameShowing(setup, "Waterfall · ")
  await press(setup, "v")
  await frameShowing(setup, "┌─ Flame · ")

  return { setup, copies }
}

describe("the Tracer's Flame view", () => {
  test("at 160 x 40 the graph takes 22 rows with two-row blocks merged by name path, and the aggregate details sit below", async () => {
    const { setup } = await showFlame(160, 40)

    expect(compact(graph(setup))).toEqual([
      "aggregate by span-name path · 6 spans · settled · width = total time, not a timeline",
      "all traces · 18.0ms",
      "request · 16.0ms  poll · 2.00ms",
      "db.query · 5.00ms  render · 4.00ms",
      "depth 1–3 of 3 · red tint or ▌ = some failed · + not ended · enter zooms the selected box",
    ])
    expect(framedRows(setup, title(setup))).toHaveLength(20)
    expect(compact(details(setup))).toEqual([
      "all traces",
      "3 traces · 0 failed · 0 running · total 18.0ms",
      "self 0ns · average 6.00ms",
      "aggregated by span-name path",
      "over 3 traces",
      "no one trace ID or attribute set",
      "",
      "Inside this path  Calls  Total  Average Failed Running",
      "request  2  16.0ms  8.00ms  0  0",
      "poll  1  2.00ms  2.00ms  0  0",
      "(self) time not covered by a child  0ns",
    ])
  })

  test("at 80 x 24 the graph takes 12 rows of one-row blocks, and the details summarise the selected path", async () => {
    const { setup } = await showFlame(80, 24)

    await press(setup, "j")

    expect([compact(graph(setup)), framedRows(setup, title(setup)).length, compact(details(setup))]).toEqual([
      [
        "6 spans · settled · width = total time, not a timeline",
        "all traces · 18.0ms",
        "request · 16.0ms  poll",
        "db.query · 5.00ms  render · 4.00ms",
        "depth 1–3 of 3 · red tint or ▌ = some failed · + not ended",
      ],
      10,
      [
        "request",
        "2 calls · 0 failed · 0 running · total 16.0ms",
        "self 7.00ms · average 8.00ms · 88.9% of parent",
        "inside: db.query 2 · render 1 · self 7.00ms",
        "2 child paths · tab details",
      ],
    ])
  })

  test("j selects the widest box below, whose details split it into its children and the time no child covers", async () => {
    const { setup } = await showFlame(160, 40)

    await press(setup, "j")

    expect(compact(details(setup))).toEqual([
      "request",
      "2 calls · 0 failed · 0 running · total 16.0ms",
      "self 7.00ms · average 8.00ms · 88.9% of parent",
      "aggregated by span-name path",
      "over 3 traces",
      "no one trace ID or attribute set",
      "",
      "Inside this path  Calls  Total  Average Failed Running",
      "db.query  2  5.00ms  2.50ms  1  0",
      "render  1  4.00ms  4.00ms  0  0",
      "(self) time not covered by a child  7.00ms",
    ])
  })

  test("a child table whose calls are partly running names its average as the mean of ended calls", async () => {
    const halfRunning = [
      span({ spanId: "one", traceId: "one", name: "root", status: succeededBetween("0", "100000000") }),
      span({
        spanId: "one-child",
        traceId: "one",
        name: "child",
        status: succeededBetween("10000000", "20000000"),
        parent: someParent(spanJson({ spanId: "one", traceId: "one", name: "root" })),
      }),
      span({ spanId: "two", traceId: "two", name: "root", status: succeededBetween("200000000", "300000000") }),
      span({
        spanId: "two-child",
        traceId: "two",
        name: "child",
        status: startedAt("250000000"),
        parent: someParent(spanJson({ spanId: "two", traceId: "two", name: "root" })),
      }),
    ]

    const { setup } = await showFlame(160, 40, tracing(Ref.makeUnsafe<ReadonlyArray<string>>([]), halfRunning))

    await press(setup, "j")
    await frameShowing(setup, "Inside this path")

    expect(
      Array.filter(
        compact(details(setup)),
        (row) => row.startsWith("Inside") || row.startsWith("child") || row.startsWith("average"),
      ),
    ).toEqual([
      "Inside this path  Calls  Total  Average Failed Running",
      expect.stringMatching(/^child +2 +\S+\+ +10\.0ms +0 +1$/),
      "average counts ended calls only",
    ])
  })

  test("in Flexoki Light the ▌ of a selected failed trace stays readable on the selection", async () => {
    const failedRoots = [
      span({ spanId: "checkout", name: "checkout", status: failedBetween("0", "8000000", "declined") }),
      span({ spanId: "poll", name: "poll", status: succeededBetween("10000000", "12000000") }),
    ]

    const { setup } = await showFlame(
      160,
      40,
      tracing(
        Ref.makeUnsafe<ReadonlyArray<string>>([]),
        failedRoots,
        appLayerWith(appConfigTestLayer({ theme: "flexoki-light", server: { port: 0 } })),
      ),
    )

    await press(setup, "j")
    await frameShowing(setup, "1 failed")

    const mark = Array.findFirst(setup.captureSpans().lines, (line) =>
      Array.some(line.spans, (drawn) => drawn.text.startsWith("checkout")),
    ).pipe(Option.flatMap((line) => Array.findFirst(line.spans, (drawn) => drawn.text === "▌")))

    expect(Option.map(mark, (drawn) => [drawn.bg.toInts(), contrast(drawn.fg, drawn.bg) >= 3])).toEqual(
      Option.some([RGBA.fromHex(builtInThemes["flexoki-light"].palette.accent).toInts(), true]),
    )
  })

  test("tab gives the details the accent, j scrolls them to the children and k back, and the graph selection stays", async () => {
    const { setup } = await showFlame(80, 24)

    await press(setup, "j")

    const onMain = borderColors(setup)

    await press(setup, "TAB")

    const focused = [borderColors(setup), compact(details(setup))]

    await pressEach(setup, Array.replicate("j", 6))

    const scrolled = compact(details(setup))

    await pressEach(setup, Array.replicate("k", 6))

    const back = compact(details(setup))

    await press(setup, "TAB", { shift: true })

    expect([onMain, ...focused, scrolled, back, borderColors(setup)]).toEqual([
      [accent, idle],
      [idle, accent],
      [
        "request",
        "2 calls · 0 failed · 0 running · total 16.0ms",
        "self 7.00ms · average 8.00ms · 88.9% of parent",
        "aggregated by span-name path",
        "over 3 traces",
      ],
      [
        "",
        "Inside this path  Calls  Total  Average Failed Running",
        "db.query  2  5.00ms  2.50ms  1  0",
        "render  1  4.00ms  4.00ms  0  0",
        "(self) time not covered by a child  7.00ms",
      ],
      [
        "request",
        "2 calls · 0 failed · 0 running · total 16.0ms",
        "self 7.00ms · average 8.00ms · 88.9% of parent",
        "aggregated by span-name path",
        "over 3 traces",
      ],
      [accent, idle],
    ])
  })

  test("j, l and h move between boxes, enter zooms the selection to the full width, and 0 resets the zoom", async () => {
    const { setup } = await showFlame(80, 24)

    await press(setup, "j")
    await press(setup, "j")
    await press(setup, "l")

    const onRender = details(setup)[0]

    await press(setup, "h")
    await press(setup, "RETURN")

    const zoomed = [title(setup), compact(graph(setup)), details(setup)[0]]

    await press(setup, "0")

    expect([onRender, zoomed, title(setup), compact(graph(setup))]).toEqual([
      "request / render",
      [
        "Flame · all 3 traces · zoomed",
        [
          "6 spans · settled · width = total time, not a timeline",
          "all traces · 18.0ms",
          "request · 16.0ms",
          "db.query · 5.00ms",
          "depth 1–3 of 3 · red tint or ▌ = some failed · + not ended",
        ],
        "request / db.query",
      ],
      "Flame · all 3 traces",
      [
        "6 spans · settled · width = total time, not a timeline",
        "all traces · 18.0ms",
        "request · 16.0ms  poll",
        "db.query · 5.00ms  render · 4.00ms",
        "depth 1–3 of 3 · red tint or ▌ = some failed · + not ended",
      ],
    ])
  })

  test("when new spans reorder the boxes on a row, the selection stays on its name path, and l moves on from its new place", async () => {
    const arrives = Deferred.makeUnsafe<void>()
    const setup = await startSession(tracingThen(arrives, thirdRequest), { width: 80, height: 24 })

    await showWaterfall(setup)
    await frameShowing(setup, "Waterfall · ")
    await press(setup, "v")
    await frameShowing(setup, "┌─ Flame · ")
    await press(setup, "j")
    await press(setup, "j")
    await press(setup, "l")

    const beforeArrival = [Array.get(compact(graph(setup)), 3), details(setup)[1]]

    Deferred.doneUnsafe(arrives, Effect.void)
    await frameShowing(setup, "2 calls · 0 failed · 0 running · total 22.0ms")

    const afterArrival = [Array.get(compact(graph(setup)), 3), details(setup)[1]]

    await press(setup, "l")

    expect([beforeArrival, afterArrival, details(setup)[0]]).toEqual([
      [Option.some("db.query · 5.00ms  render · 4.00ms"), "1 call · 0 failed · 0 running · total 4.00ms"],
      [Option.some("render · 22.0ms  db.query"), "2 calls · 0 failed · 0 running · total 22.0ms"],
      "request / db.query",
    ])
  })

  test("y copies the selected box's name path, and o says a box has no one source location", async () => {
    const { setup, copies } = await showFlame(160, 40)

    await press(setup, "j")
    await press(setup, "y")
    await frameShowing(setup, "Copied")

    const copied = [Ref.getUnsafe(copies), noticeRow(setup)]

    await press(setup, "o")

    expect([...copied, noticeRow(setup)]).toEqual([
      ["all traces › request"],
      " Copied the name path of request: all traces › request",
      " request stands for every span on its name path, so it has no one source location",
    ])
  })

  test("t shows only the trace the waterfall selected, and t again every trace", async () => {
    const { setup } = await showFlame(160, 40)

    await press(setup, "v", { shift: true })
    await press(setup, "t")
    await press(setup, "k")
    await press(setup, "k")
    await press(setup, "v")
    await press(setup, "t")

    const oneTrace = [title(setup), Array.take(compact(graph(setup)), 3), details(setup)[4]]

    await press(setup, "t")

    expect([oneTrace, title(setup)]).toEqual([
      [
        "Flame · trace request",
        [
          "aggregate by span-name path · 3 spans · settled · width = total time, not a timeline",
          "request · 10.0ms",
          "render · 4.00ms  db.query · 3.00ms",
        ],
        "in trace request",
      ],
      "Flame · all 3 traces",
    ])
  })

  test("with nothing selected in the waterfall, t shows the newest trace", async () => {
    const { setup } = await showFlame(80, 24)

    await press(setup, "t")

    expect([title(setup), Array.get(compact(graph(setup)), 1)]).toEqual([
      "Flame · trace poll",
      Option.some("poll · 2.00ms"),
    ])
  })

  test("the waterfall's keys do not reach it from the flame view, so j and g leave its selection alone", async () => {
    const { setup } = await showFlame(80, 24)

    await press(setup, "v", { shift: true })
    await press(setup, "t")
    await press(setup, "k")
    await press(setup, "v")
    await frameShowing(setup, "┌─ Flame · ")
    await press(setup, "j")
    await press(setup, "g")
    await press(setup, "v", { shift: true })
    await frameShowing(setup, "Waterfall · ")

    expect(framedRows(setup, "Selected span")[0]).toBe("request")
  })

  test("spans longer than a number holds, or ending before they start, still draw with finite figures", async () => {
    const arrives = Deferred.makeUnsafe<void>()
    const setup = await startSession(tracingThen(arrives, spansBeyondAnyNumber), { width: 80, height: 24 })

    await showWaterfall(setup)
    await frameShowing(setup, "Waterfall · ")
    await press(setup, "v")
    await frameShowing(setup, "┌─ Flame · ")
    Deferred.doneUnsafe(arrives, Effect.void)
    await frameShowing(setup, "skewed")

    const everyTrace = [Array.take(compact(graph(setup)), 3), Array.take(details(setup), 3)]

    await press(setup, "j")
    await press(setup, "l")
    await press(setup, "l")

    expect([everyTrace, Array.take(details(setup), 3)]).toEqual([
      [
        [
          "10 spans · live · width = total time, not a timeline",
          "all traces · 27021598s+",
          "ancient · 9007199s+  endless · 9007199s  skewed · 9007199s",
        ],
        ["all traces", "7 traces · 0 failed · 1 running · total 27021598s+", "self 0ns · mean of 6 ended 3002400s"],
      ],
      [
        "skewed",
        "2 calls · 0 failed · 0 running · total 9007199s",
        "self 9007199s · average 4503600s · 33.3% of parent",
      ],
    ])
  })

  test("a path deeper than the graph shows the depths in view and how many there are", async () => {
    const chain = Array.map(Array.range(0, 11), (depth) =>
      span({
        spanId: `d${depth}`,
        name: `d${depth}`,
        status: succeededBetween("0", "10000000"),
        parent: depth === 0 ? noParent : someParent(spanJson({ spanId: `d${depth - 1}`, name: `d${depth - 1}` })),
      }),
    )

    const { setup } = await showFlame(80, 24, tracing(Ref.makeUnsafe<ReadonlyArray<string>>([]), chain))

    const top = Array.takeRight(graph(setup), 1)

    await pressEach(setup, Array.replicate("j", 12))

    expect([top, Array.takeRight(graph(setup), 1), details(setup)[0]]).toEqual([
      ["depth 1–8 of 13 · red tint or ▌ = some failed · + not ended"],
      ["depth 6–13 of 13 · red tint or ▌ = some failed · + not ended"],
      "d0 / d1 / d2 / d3 / d4 / d5 / d6 / d7 / d8 / d9 / d10 / d11",
    ])
  })

  test("the status line offers the view switch and the flame keys", async () => {
    const { setup } = await showFlame(160, 40)

    expect(statusRow(setup)).toBe(
      " q quit  ? help  ctrl+x menu  v view  j/k/h/l select  enter zoom  t trace  0 reset zoom  y copy  o location  tab/shift+tab pane  [/] section",
    )
  })

  test("remapped zoom and scope keys drive the views and their hints", async () => {
    const remapped = tracing(
      Ref.makeUnsafe<ReadonlyArray<string>>([]),
      spans,
      appLayerWith(appConfigTestLayer({ keybinds: { flame_zoom: "z", timeline_scope: "a" } })),
    )

    const setup = await startSession(remapped, { width: 160, height: 40 })

    await showWaterfall(setup)
    await frameShowing(setup, "a all traces")

    const scopeHint = Option.map(
      Array.findFirst(setup.captureCharFrame().split("\n"), (row) => row.includes(" · a all traces")),
      (row) =>
        row
          .replace(/^│ /, "")
          .replace(/ +│.*$/, "")
          .split(" · ")
          .slice(-2),
    )

    await press(setup, "a")
    await frameShowing(setup, "Waterfall · all traces")
    await press(setup, "v")
    await frameShowing(setup, "┌─ Flame · ")
    await press(setup, "j")
    await press(setup, "z")

    expect([scopeHint, title(setup), graph(setup).at(-1)]).toEqual([
      Option.some(["following", "a all traces"]),
      "Flame · all 3 traces · zoomed",
      "depth 1–3 of 3 · red tint or ▌ = some failed · + not ended · z zooms the selected box",
    ])
  })
})
