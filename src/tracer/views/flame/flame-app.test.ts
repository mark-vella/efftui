import { expect, setDefaultTimeout, test } from "bun:test"
import * as Array from "effect/Array"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"

import type { AppLayer } from "@efftui/app/runtime.ts"
import { terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import * as TestLayer from "@efftui/testing/app-layer.ts"
import * as AppSession from "@efftui/testing/app-session.ts"
import { framedRows } from "@efftui/testing/frames.ts"
import { showWaterfall } from "@efftui/testing/populated-app.ts"
import { builtInThemes } from "@efftui/theme/catalog.ts"
import { contrast } from "@efftui/theme/contrast.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import type * as SpanTree from "@efftui/tracer/SpanTree.ts"
import * as Fixtures from "@efftui/tracer/fixtures.ts"
import { RGBA } from "@opentui/core"
import type { TestRendererSetup } from "@opentui/core/testing"

Duration.seconds(15).pipe(Duration.toMillis, setDefaultTimeout)

const childOf = (parentId: string) => Fixtures.someParent(Fixtures.spanJson({ spanId: parentId, name: "request" }))

const spans = [
  Fixtures.span({ spanId: "first", name: "request", status: Fixtures.succeededBetween("0", "10000000") }),
  Fixtures.span({
    spanId: "first-query",
    name: "db.query",
    status: Fixtures.succeededBetween("1000000", "4000000"),
    parent: childOf("first"),
  }),
  Fixtures.span({
    spanId: "first-render",
    name: "render",
    status: Fixtures.succeededBetween("5000000", "9000000"),
    parent: childOf("first"),
  }),
  Fixtures.span({ spanId: "second", name: "request", status: Fixtures.succeededBetween("20000000", "26000000") }),
  Fixtures.span({
    spanId: "second-query",
    name: "db.query",
    status: Fixtures.failedBetween("21000000", "23000000", "timeout"),
    parent: childOf("second"),
  }),
  Fixtures.span({ spanId: "poll", name: "poll", status: Fixtures.succeededBetween("30000000", "32000000") }),
]

const tracing = (
  copies: Ref.Ref<ReadonlyArray<string>>,
  ingested: ReadonlyArray<SpanTree.Telemetry> = spans,
  app: AppLayer = TestLayer.appLayerOn(0, terminalRecordingLayer(copies)),
): AppLayer =>
  Layer.effectDiscard(
    SpanStore.use((store) =>
      Effect.forEach(ingested, (message) => store.ingest(Fixtures.reported(message)), {
        concurrency: 1,
        discard: true,
      }),
    ),
  ).pipe(Layer.provideMerge(app))

const thirdRequest = [
  Fixtures.span({ spanId: "third", name: "request", status: Fixtures.succeededBetween("40000000", "60000000") }),
  Fixtures.span({
    spanId: "third-render",
    name: "render",
    status: Fixtures.succeededBetween("41000000", "59000000"),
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
            Effect.forEach(later, (message) => store.ingest(Fixtures.reported(message)), {
              concurrency: 1,
              discard: true,
            }),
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
  Function.pipe(
    setup.captureSpans().lines,
    Array.flatMap((line) => line.spans),
    Array.filter((drawn) => drawn.text.startsWith("┌")),
    Array.map((drawn) => drawn.fg.toInts()),
  )

type Rgba = ReturnType<RGBA["toInts"]>

const accent: Rgba = [122, 162, 247, 255]

const idle: Rgba = [54, 57, 77, 255]

const showFlame = async (width: number, height: number, layer?: AppLayer) => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const setup = await AppSession.startSession(layer ?? tracing(copies), { width, height })

  await showWaterfall(setup)
  await AppSession.frameShowing(setup, "Waterfall · ")
  await AppSession.press(setup, "v")
  await AppSession.frameShowing(setup, "┌─ Flame · ")

  return { setup, copies }
}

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

  await AppSession.press(setup, "j")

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

  await AppSession.press(setup, "j")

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
    Fixtures.span({
      spanId: "one",
      traceId: "one",
      name: "root",
      status: Fixtures.succeededBetween("0", "100000000"),
    }),
    Fixtures.span({
      spanId: "one-child",
      traceId: "one",
      name: "child",
      status: Fixtures.succeededBetween("10000000", "20000000"),
      parent: Fixtures.someParent(Fixtures.spanJson({ spanId: "one", traceId: "one", name: "root" })),
    }),
    Fixtures.span({
      spanId: "two",
      traceId: "two",
      name: "root",
      status: Fixtures.succeededBetween("200000000", "300000000"),
    }),
    Fixtures.span({
      spanId: "two-child",
      traceId: "two",
      name: "child",
      status: Fixtures.startedAt("250000000"),
      parent: Fixtures.someParent(Fixtures.spanJson({ spanId: "two", traceId: "two", name: "root" })),
    }),
  ]

  const { setup } = await showFlame(160, 40, tracing(Ref.makeUnsafe<ReadonlyArray<string>>([]), halfRunning))

  await AppSession.press(setup, "j")
  await AppSession.frameShowing(setup, "Inside this path")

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
    Fixtures.span({
      spanId: "checkout",
      name: "checkout",
      status: Fixtures.failedBetween("0", "8000000", "declined"),
    }),
    Fixtures.span({ spanId: "poll", name: "poll", status: Fixtures.succeededBetween("10000000", "12000000") }),
  ]

  const { setup } = await showFlame(
    160,
    40,
    tracing(
      Ref.makeUnsafe<ReadonlyArray<string>>([]),
      failedRoots,
      TestLayer.appLayerWith(TestLayer.appConfigTestLayer({ theme: "flexoki-light", server: { port: 0 } })),
    ),
  )

  await AppSession.press(setup, "j")
  await AppSession.frameShowing(setup, "1 failed")

  const maybeMark = Array.findFirst(setup.captureSpans().lines, (line) =>
    Array.some(line.spans, (drawn) => drawn.text.startsWith("checkout")),
  ).pipe(Option.flatMap((line) => Array.findFirst(line.spans, (drawn) => drawn.text === "▌")))

  expect(Option.map(maybeMark, (drawn) => [drawn.bg.toInts(), contrast(drawn.fg, drawn.bg) >= 3])).toEqual(
    Option.some([RGBA.fromHex(builtInThemes["flexoki-light"].palette.accent).toInts(), true]),
  )
})

test("tab gives the details the accent, j scrolls them to the children and k back, and the graph selection stays", async () => {
  const { setup } = await showFlame(80, 24)

  await AppSession.press(setup, "j")

  const onMain = borderColors(setup)

  await AppSession.press(setup, "TAB")

  const focused = [borderColors(setup), compact(details(setup))]

  await AppSession.pressEach(setup, Array.replicate("j", 6))

  const scrolled = compact(details(setup))

  await AppSession.pressEach(setup, Array.replicate("k", 6))

  const back = compact(details(setup))

  await AppSession.press(setup, "TAB", { shift: true })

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

  await AppSession.press(setup, "j")
  await AppSession.press(setup, "j")
  await AppSession.press(setup, "l")

  const onRender = details(setup)[0]

  await AppSession.press(setup, "h")
  await AppSession.press(setup, "RETURN")

  const zoomed = [title(setup), compact(graph(setup)), details(setup)[0]]

  await AppSession.press(setup, "0")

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
  const setup = await AppSession.startSession(tracingThen(arrives, thirdRequest), { width: 80, height: 24 })

  await showWaterfall(setup)
  await AppSession.frameShowing(setup, "Waterfall · ")
  await AppSession.press(setup, "v")
  await AppSession.frameShowing(setup, "┌─ Flame · ")
  await AppSession.press(setup, "j")
  await AppSession.press(setup, "j")
  await AppSession.press(setup, "l")

  const beforeArrival = [Array.get(compact(graph(setup)), 3), details(setup)[1]]

  Deferred.doneUnsafe(arrives, Effect.void)
  await AppSession.frameShowing(setup, "2 calls · 0 failed · 0 running · total 22.0ms")

  const afterArrival = [Array.get(compact(graph(setup)), 3), details(setup)[1]]

  await AppSession.press(setup, "l")

  expect([beforeArrival, afterArrival, details(setup)[0]]).toEqual([
    [Option.some("db.query · 5.00ms  render · 4.00ms"), "1 call · 0 failed · 0 running · total 4.00ms"],
    [Option.some("render · 22.0ms  db.query"), "2 calls · 0 failed · 0 running · total 22.0ms"],
    "request / db.query",
  ])
})

test("y copies the selected box's name path, and o says a box has no one source location", async () => {
  const { setup, copies } = await showFlame(160, 40)

  await AppSession.press(setup, "j")
  await AppSession.press(setup, "y")
  await AppSession.frameShowing(setup, "Copied")

  const copied = [Ref.getUnsafe(copies), AppSession.noticeRow(setup)]

  await AppSession.press(setup, "o")
  await AppSession.frameShowing(setup, "request stands for every span")

  expect([...copied, AppSession.noticeRow(setup)]).toEqual([
    ["all traces › request"],
    " Copied the name path of request: all traces › request",
    " request stands for every span on its name path, so it has no one source location",
  ])
})

test("t shows only the trace the waterfall selected, and t again every trace", async () => {
  const { setup } = await showFlame(160, 40)

  await AppSession.press(setup, "v", { shift: true })
  await AppSession.press(setup, "t")
  await AppSession.press(setup, "k")
  await AppSession.press(setup, "k")
  await AppSession.press(setup, "v")
  await AppSession.press(setup, "t")

  const oneTrace = [title(setup), Array.take(compact(graph(setup)), 3), details(setup)[4]]

  await AppSession.press(setup, "t")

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

  await AppSession.press(setup, "t")

  expect([title(setup), Array.get(compact(graph(setup)), 1)]).toEqual([
    "Flame · trace poll",
    Option.some("poll · 2.00ms"),
  ])
})

test("the waterfall's keys do not reach it from the flame view, so j and g leave its selection alone", async () => {
  const { setup } = await showFlame(80, 24)

  await AppSession.press(setup, "v", { shift: true })
  await AppSession.press(setup, "t")
  await AppSession.press(setup, "k")
  await AppSession.press(setup, "v")
  await AppSession.frameShowing(setup, "┌─ Flame · ")
  await AppSession.press(setup, "j")
  await AppSession.press(setup, "g")
  await AppSession.press(setup, "v", { shift: true })
  await AppSession.frameShowing(setup, "Waterfall · ")

  expect(framedRows(setup, "Selected span")[0]).toBe("request")
})

test("spans longer than a number holds, or ending before they start, still draw with finite figures", async () => {
  const arrives = Deferred.makeUnsafe<void>()

  const setup = await AppSession.startSession(tracingThen(arrives, Fixtures.spansBeyondAnyNumber), {
    width: 80,
    height: 24,
  })

  await showWaterfall(setup)
  await AppSession.frameShowing(setup, "Waterfall · ")
  await AppSession.press(setup, "v")
  await AppSession.frameShowing(setup, "┌─ Flame · ")
  Deferred.doneUnsafe(arrives, Effect.void)
  await AppSession.frameShowing(setup, "skewed")

  const everyTrace = [Array.take(compact(graph(setup)), 3), Array.take(details(setup), 3)]

  await AppSession.press(setup, "j")
  await AppSession.press(setup, "l")
  await AppSession.press(setup, "l")

  expect([everyTrace, Array.take(details(setup), 3)]).toEqual([
    [
      [
        "10 spans · live · width = total time, not a timeline",
        "all traces · 27021598s+",
        "ancient · 9007199s+  endless · 9007199s  skewed · 9007199s",
      ],
      ["all traces", "7 traces · 0 failed · 1 running · total 27021598s+", "self 0ns · mean of 6 ended 3002400s"],
    ],
    ["skewed", "2 calls · 0 failed · 0 running · total 9007199s", "self 9007199s · average 4503600s · 33.3% of parent"],
  ])
})

test("a path deeper than the graph shows the depths in view and how many there are", async () => {
  const chain = Array.map(Array.range(0, 11), (depth) =>
    Fixtures.span({
      spanId: `d${depth}`,
      name: `d${depth}`,
      status: Fixtures.succeededBetween("0", "10000000"),
      parent:
        depth === 0
          ? Fixtures.noParent
          : Fixtures.someParent(Fixtures.spanJson({ spanId: `d${depth - 1}`, name: `d${depth - 1}` })),
    }),
  )

  const { setup } = await showFlame(80, 24, tracing(Ref.makeUnsafe<ReadonlyArray<string>>([]), chain))

  const top = Array.takeRight(graph(setup), 1)

  await AppSession.pressEach(setup, Array.replicate("j", 12))

  expect([top, Array.takeRight(graph(setup), 1), details(setup)[0]]).toEqual([
    ["depth 1–8 of 13 · red tint or ▌ = some failed · + not ended"],
    ["depth 6–13 of 13 · red tint or ▌ = some failed · + not ended"],
    "d0 / d1 / d2 / d3 / d4 / d5 / d6 / d7 / d8 / d9 / d10 / d11",
  ])
})

test("the status line offers the view switch and the flame keys", async () => {
  const { setup } = await showFlame(160, 40)

  expect(AppSession.statusRow(setup)).toBe(
    " q quit  ? help  ctrl+x menu  v view  j/k/h/l select  enter zoom  t trace  0 reset zoom  y copy  o location  tab/shift+tab pane  [/] section",
  )
})

test("remapped zoom and scope keys drive the views and their hints", async () => {
  const remapped = tracing(
    Ref.makeUnsafe<ReadonlyArray<string>>([]),
    spans,
    TestLayer.appLayerWith(TestLayer.appConfigTestLayer({ keybinds: { flame_zoom: "z", timeline_scope: "a" } })),
  )

  const setup = await AppSession.startSession(remapped, { width: 160, height: 40 })

  await showWaterfall(setup)
  await AppSession.frameShowing(setup, "a all traces")

  const maybeScopeHint = Function.pipe(
    setup.captureCharFrame().split("\n"),
    Array.findFirst((row) => row.includes(" · a all traces")),
    Option.map((row) =>
      row
        .replace(/^│ /, "")
        .replace(/ +│.*$/, "")
        .split(" · ")
        .slice(-2),
    ),
  )

  await AppSession.press(setup, "a")
  await AppSession.frameShowing(setup, "Waterfall · all traces")
  await AppSession.press(setup, "v")
  await AppSession.frameShowing(setup, "┌─ Flame · ")
  await AppSession.press(setup, "j")
  await AppSession.press(setup, "z")

  expect([maybeScopeHint, title(setup), graph(setup).at(-1)]).toEqual([
    Option.some(["following", "a all traces"]),
    "Flame · all 3 traces · zoomed",
    "depth 1–3 of 3 · red tint or ▌ = some failed · + not ended · z zooms the selected box",
  ])
})
