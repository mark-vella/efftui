import { expect, setDefaultTimeout, test } from "bun:test"
import * as Array from "effect/Array"
import * as Clock from "effect/Clock"
import * as DateTime from "effect/DateTime"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Scope from "effect/Scope"

import type { AppLayer } from "@efftui/app/runtime.ts"
import { terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import * as TestLayer from "@efftui/testing/app-layer.ts"
import * as AppSession from "@efftui/testing/app-session.ts"
import { framedRows } from "@efftui/testing/frames.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import type * as SpanTree from "@efftui/tracer/SpanTree.ts"
import * as Fixtures from "@efftui/tracer/fixtures.ts"
import type { RGBA } from "@opentui/core"
import type { TestRendererSetup } from "@opentui/core/testing"

Duration.seconds(15).pipe(Duration.toMillis, setDefaultTimeout)

const ingesting = (spans: ReadonlyArray<SpanTree.Telemetry>) =>
  Layer.effectDiscard(
    SpanStore.use((store) =>
      Effect.forEach(spans, (message) => store.ingest(Fixtures.reported(message)), { concurrency: 1, discard: true }),
    ),
  )

const tracing = (spans: ReadonlyArray<SpanTree.Telemetry>, layer: AppLayer = TestLayer.appLayerOn(0)): AppLayer =>
  ingesting(spans).pipe(Layer.provideMerge(layer))

const monotonicNanos = () => AppSession.inScope(Scope.makeUnsafe(), Clock.monotonicTimeNanos)

const tree = (setup: TestRendererSetup) => framedRows(setup, "Tree · newest first")

const details = (setup: TestRendererSetup) => framedRows(setup, "Selected span")

const compact = (rows: ReadonlyArray<string>) => Array.map(rows, (row) => row.replaceAll(/(\S) {2,}/g, "$1  "))

const overflowLine = (setup: TestRendererSetup) =>
  Function.pipe(
    tree(setup),
    Array.findFirst((row) => row.startsWith("rows ")),
    Option.getOrElse(() => ""),
  )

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

const showDeclinedPayment = async (
  width: number,
  height: number,
  layer: AppLayer = tracing(Fixtures.checkoutTraces(40)),
) => {
  const setup = await AppSession.startSession(layer, { width, height })

  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "Checkout.submit")
  await AppSession.press(setup, "j")
  await AppSession.press(setup, "l")
  await AppSession.press(setup, "j")
  await AppSession.frameShowing(setup, "payment-39")

  return setup
}

test("at 160 x 40 the span table fills the left with its summary and overflow line, and the selected failed span's facts sit beside it", async () => {
  const setup = await showDeclinedPayment(160, 40)

  expect(compact(Array.take(tree(setup), 8))).toEqual([
    "all clients · 40 traces · 200 spans · 26 failed · 0 running",
    "",
    "Operation  Duration  Outcome",
    "▸ Checkout.submit  240.00ms  OK",
    "▾ Checkout.submit  239.00ms  FAILED",
    "  ▸ Payment.authorize  139.00ms  FAILED",
    "  · Inventory.reserve  40.00ms  OK",
    "  · Cart.load  19.00ms  OK",
  ])
  expect(overflowLine(setup)).toBe("rows 1–29 of 43 · ↓ 14 below · selected 3")
  expect(compact(details(setup))).toEqual([
    "Payment.authorize",
    "FAILED · 139.00ms · PaymentDeclined",
    "",
    "Outcome",
    "PaymentDeclined: insufficient funds",
    "",
    "Compared with the same name",
    "40 ended, all retained traces",
    "p50  ≤126ms",
    "p95  ≤140ms",
    "p99  = max 140ms (n < 100)",
    "this span 139.00ms",
    "against 39 others",
    "faster  38",
    "tied  0",
    "slower  1",
    "≤ log-bucket bound, 0–7% high",
    "",
    "Identity",
    "location  not sent",
    "trace  trace-39",
    "span  payment-39",
    "parent  checkout-39",
    "",
    "Attributes · 2",
    "order.id  ord_39",
    "payment.method  card",
    "",
    "Events · 2",
    "+1.00ms  payment.requested",
    "amount  149.00",
    "+90.00ms  payment.declined",
    "reason  insufficient_funds",
  ])
})

test("at 80 x 24 the table keeps five rows and the overflow line, and a summary of the selected span fits below", async () => {
  const setup = await showDeclinedPayment(80, 24)

  expect([compact(tree(setup)), compact(details(setup))]).toEqual([
    [
      "all clients · 40 traces · 200 spans · 26 failed · 0 running",
      "Operation  Duration  Outcome",
      "▸ Checkout.submit  240.00ms  OK",
      "▾ Checkout.submit  239.00ms  FAILED",
      "  ▸ Payment.authorize  139.00ms  FAILED",
      "  · Inventory.reserve  40.00ms  OK",
      "  · Cart.load  19.00ms  OK",
      "▸ Checkout.submit  238.00ms  OK",
      "rows 1–6 of 43 · ↓ 37 below · selected 3",
    ],
    [
      "Payment.authorize",
      "FAILED · 139.00ms · PaymentDeclined",
      "38 faster, 0 tied, 1 slower of 39 others · p50 ≤126ms",
      "location not sent · trace trace-39 · span payment-39",
      expect.stringMatching(/^event payment\.declined {2}reason=insufficient_funds$/),
      "2 attributes · 2 events · tab details",
    ],
  ])
})

test("at 120 x 35 the selected span's comparison reads the ≤ bound's accuracy in full", async () => {
  const setup = await showDeclinedPayment(120, 35)

  expect(Array.filter(details(setup), (row) => row.startsWith("≤ "))).toEqual(["≤ log-bucket bound, 0–7% high"])
})

test("at 120 x 35 a 32-character trace id shows whole beside the data, and a long value ends after a whole word while y copies it whole", async () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const traceId = "a3ce929d0e0e47364bf92f3577b34da6"
  const note = "the payment provider declined card 4242 after 3 retries within 1250ms of the request"

  const setup = await AppSession.startSession(
    tracing(
      [
        Fixtures.span({
          spanId: "pay",
          traceId,
          name: "pay",
          status: Fixtures.succeededBetween("1000", "2000"),
          attributes: Fixtures.wireJson([["note", note]]),
        }),
      ],
      TestLayer.appLayerOn(0, terminalRecordingLayer(copies)),
    ),
    { width: 120, height: 35 },
  )

  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "note")

  const shown = compact(details(setup))

  const noteRow = Function.pipe(
    shown,
    Array.findFirst((row) => row.startsWith("note  ")),
    Option.getOrThrow,
  )

  const kept = noteRow.slice("note  ".length, -" …".length)
  const stops = Array.filter(shown, (row) => row !== "")

  await AppSession.press(setup, "TAB")

  await AppSession.pressEach(setup, Array.replicate("j", stops.indexOf(noteRow)))

  await AppSession.press(setup, "y")
  await AppSession.frameShowing(setup, "Copied")

  expect(shown).toContain(`trace  ${traceId}`)
  expect(noteRow).toEndWith(" …")
  expect([note.startsWith(kept), note.charAt(kept.length)]).toEqual([true, " "])
  expect(Ref.getUnsafe(copies)).toEqual([note])
})

test("at 120 x 35 an id or value longer than 512 characters ends after a whole token with the mark, and y copies it whole", async () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const traceId = `a${"\u0301".repeat(511)}TAIL`
  const note = `trace x${"\u0301".repeat(300)} span y${"\u0300".repeat(300)} end`

  const setup = await AppSession.startSession(
    tracing(
      [
        Fixtures.span({
          spanId: "pay",
          traceId,
          name: "pay",
          status: Fixtures.succeededBetween("1000", "2000"),
          attributes: Fixtures.wireJson([["note", note]]),
        }),
      ],
      TestLayer.appLayerOn(0, terminalRecordingLayer(copies)),
    ),
    { width: 120, height: 35 },
  )

  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "note")

  const shown = compact(details(setup))

  const noteRow = Function.pipe(
    shown,
    Array.findFirst((row) => row.startsWith("note  ")),
    Option.getOrThrow,
  )

  const stops = Array.filter(shown, (row) => row !== "")

  await AppSession.press(setup, "TAB")

  await AppSession.pressEach(setup, Array.replicate("j", stops.indexOf(noteRow)))

  await AppSession.press(setup, "y")
  await AppSession.frameShowing(setup, "Copied")

  expect(shown).toContain("trace  …")
  expect([noteRow.startsWith("note  trace"), noteRow.endsWith(" span …"), noteRow.includes("end")]).toEqual([
    true,
    true,
    false,
  ])
  expect(Ref.getUnsafe(copies)).toEqual([note])
})

test("at 160 x 40 an attribute or event attribute shows whole when it fits, the mark alone when one token passes 512 characters, and y copies each whole", async () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const note = `HEAD ${"\u0301".repeat(494)}TAILEND`
  const blob = `ab${"\u0301".repeat(510)}TAIL`
  const detail = `cd${"\u0300".repeat(510)}TAIL`

  const setup = await AppSession.startSession(
    tracing(
      [
        Fixtures.span({
          spanId: "pay",
          name: "pay",
          status: Fixtures.succeededBetween("1000", "2000"),
          attributes: Fixtures.wireJson([
            ["note", note],
            ["blob", blob],
          ]),
        }),
        Fixtures.eventWith({
          spanId: "pay",
          name: "chunk",
          startTime: "1500",
          attributes: Fixtures.wireJson({ detail }),
        }),
      ],
      TestLayer.appLayerOn(0, terminalRecordingLayer(copies)),
    ),
    { width: 160, height: 40 },
  )

  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "detail")

  const stops = Array.filter(compact(details(setup)), (row) => row !== "")

  const rowOf = (label: string) =>
    Function.pipe(
      stops,
      Array.findFirst((row) => row.startsWith(`${label}  `)),
      Option.getOrThrow,
    )

  const rows = Array.map(["note", "blob", "detail"], rowOf)
  const targets = Array.map(rows, (row) => stops.indexOf(row))
  const moves = Array.zip([0, ...targets], targets)

  await AppSession.press(setup, "TAB")

  await AppSession.inOrder(Array.zip(moves, ["note", "blob", "detail"]), async ([[from, to], label]) => {
    await AppSession.pressEach(setup, Array.replicate("j", to - from))
    await AppSession.press(setup, "y")
    await AppSession.frameShowing(setup, `Copied ${label}`)
  })

  expect([rows[0]?.startsWith("note  HEAD"), rows[0]?.endsWith("TAILEND"), rows[1], rows[2]]).toEqual([
    true,
    true,
    "blob  …",
    "detail  …",
  ])
  expect(Ref.getUnsafe(copies)).toEqual([note, blob, detail])
})

test("at 160 x 40 a trace id holding 100,000 spaces opens the Tree and focuses its details within a second", async () => {
  const traceId = `head${" ".repeat(100_000)}tail`

  const setup = await AppSession.startSession(
    tracing([
      Fixtures.span({ spanId: "pay", traceId, name: "pay", status: Fixtures.succeededBetween("1000", "2000") }),
    ]),
    { width: 160, height: 40 },
  )

  const start = await monotonicNanos()

  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "trace  head …")
  await AppSession.press(setup, "TAB")

  const borders = borderColors(setup)
  const elapsed = Duration.nanos((await monotonicNanos()) - start)

  expect(compact(details(setup))).toContain("trace  head …")
  expect(borders).toContainEqual(accent)
  expect(Duration.toMillis(elapsed)).toBeLessThan(1000)
})

test("the narrow summary names the key that is bound to the next pane", async () => {
  const layer = tracing(
    Fixtures.checkoutTraces(40),
    TestLayer.appLayerWith(TestLayer.appConfigTestLayer({ keybinds: { pane_next: "ctrl+o" } })),
  )

  const setup = await showDeclinedPayment(80, 24, layer)

  expect(details(setup).at(-1)).toBe("2 attributes · 2 events · ctrl+o details")
})

test("tab gives the details the accent and every fact, j moves its cursor without moving the span cursor, and y copies that line", async () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])

  const setup = await showDeclinedPayment(
    80,
    24,
    tracing(Fixtures.checkoutTraces(40), TestLayer.appLayerOn(0, terminalRecordingLayer(copies))),
  )

  const onMain = borderColors(setup)

  await AppSession.press(setup, "TAB")

  const focused = borderColors(setup)
  const firstLine = details(setup)[0]

  await AppSession.pressEach(setup, Array.replicate("j", 22))

  await AppSession.press(setup, "y")
  await AppSession.frameShowing(setup, "Copied")

  const copiedNotice = AppSession.noticeRow(setup)

  await AppSession.press(setup, "TAB", { shift: true })
  await AppSession.press(setup, "y")
  await AppSession.frameShowing(setup, "Copied the span ID")

  expect([onMain, focused, borderColors(setup)]).toEqual([
    [accent, idle],
    [idle, accent],
    [accent, idle],
  ])
  expect([firstLine, copiedNotice]).toEqual(["Payment.authorize", " Copied payment.method: card"])
  expect(Ref.getUnsafe(copies)).toEqual(["card", "payment-39"])
})

test("at 80 x 24 the details cursor reaches p50, p95 and p99 and walks back to the outcome, leaving the span cursor alone", async () => {
  const setup = await AppSession.startSession(tracing(Fixtures.checkoutTraces(40)), { width: 80, height: 24 })

  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "rows 1–6 of 40")

  const table = tree(setup)

  await AppSession.press(setup, "TAB")

  await AppSession.pressEach(setup, Array.replicate("j", 8))

  const atP99 = compact(details(setup))

  await AppSession.pressEach(setup, Array.replicate("k", 8))

  expect([atP99, compact(details(setup)), tree(setup)]).toEqual([
    [
      "",
      "Compared with the same name",
      "40 ended, all retained traces",
      "p50  ≤224ms",
      "p95  ≤240ms",
      "p99  = max 240ms (n < 100)",
    ],
    ["Checkout.submit", "OK · 240.00ms", "", "Outcome", "succeeded", ""],
    table,
  ])
})

test("y copies an event and each of its attributes whole, past 500 characters and across line breaks", async () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
  const payload = `${"x".repeat(600)}END`

  const traced = [
    Fixtures.span({ spanId: "upload", name: "upload", status: Fixtures.succeededBetween("1000", "9000") }),
    Fixtures.eventWith({
      spanId: "upload",
      name: "chunk",
      startTime: "1500",
      attributes: Fixtures.wireJson({ payload, note: "first\nsecond" }),
    }),
  ]

  const setup = await AppSession.startSession(
    tracing(traced, TestLayer.appLayerOn(0, terminalRecordingLayer(copies))),
    {
      width: 80,
      height: 24,
    },
  )

  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "upload")
  await AppSession.press(setup, "TAB")

  await AppSession.pressEach(setup, Array.replicate("j", 30))

  await AppSession.press(setup, "y")
  await AppSession.frameShowing(setup, "Copied note")
  await AppSession.press(setup, "k")
  await AppSession.press(setup, "y")
  await AppSession.frameShowing(setup, "Copied payload")
  await AppSession.press(setup, "k")
  await AppSession.press(setup, "y")
  await AppSession.frameShowing(setup, "Copied the event chunk")

  expect(Ref.getUnsafe(copies)).toEqual(["first\nsecond", payload, `chunk  payload=${payload}, note=first\nsecond`])
})

test.each([
  { view: "Operations", keys: ["v"], details: "Selected operation" },
  { view: "Heatmap", keys: ["v", "v"], details: "Selected cell" },
] as const)("tab moves the accent to $details and shift+tab moves it back", async (example) => {
  const setup = await AppSession.startSession(tracing(Fixtures.checkoutTraces(5)), { width: 160, height: 40 })

  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "Checkout.submit")

  await AppSession.pressEach(setup, example.keys)

  await AppSession.frameShowing(setup, `┌─ ${example.details} ─`)

  const before = borderColors(setup)

  await AppSession.press(setup, "TAB")

  const focused = borderColors(setup)

  await AppSession.press(setup, "TAB", { shift: true })

  expect([before, focused, borderColors(setup)]).toEqual([
    [accent, idle],
    [idle, accent],
    [accent, idle],
  ])
})

test("spans that arrive later join the table at the top, the counts follow, and the followed newest span's details with them", async () => {
  const arrives = Deferred.makeUnsafe<void>()

  const later = Layer.effectDiscard(
    SpanStore.use((store) =>
      Effect.forkScoped(
        arrives.pipe(
          Deferred.await,
          Effect.andThen(
            Effect.forEach(Fixtures.checkoutTraces(3), (message) => store.ingest(Fixtures.reported(message)), {
              concurrency: 1,
              discard: true,
            }),
          ),
        ),
      ),
    ),
  )

  const setup = await AppSession.startSession(later.pipe(Layer.provideMerge(tracing([]))), { width: 160, height: 40 })

  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "No spans yet.")

  const empty = [tree(setup)[0], details(setup)[0]]

  Deferred.doneUnsafe(arrives, Effect.void)
  await AppSession.frameShowing(setup, "checkout-3")

  expect(empty).toEqual(["all clients · 0 traces · 0 spans · 0 failed · 0 running", "No span selected."])
  expect([tree(setup)[0], compact(tree(setup))[3], ...details(setup).slice(0, 2)]).toEqual([
    "all clients · 3 traces · 15 spans · 2 failed · 0 running",
    "▸ Checkout.submit  203.00ms  FAILED",
    "Checkout.submit",
    "FAILED · 203.00ms · PaymentDeclined",
  ])
})

test("the header and the Tree count the same spans in every frame while spans arrive", async () => {
  const store = Deferred.makeUnsafe<SpanStore["Service"]>()
  const sharingStore = Layer.effectDiscard(SpanStore.use((shared) => Deferred.succeed(store, shared)))
  const layer = sharingStore.pipe(Layer.provideMerge(tracing(Fixtures.checkoutTraces(1))))
  const { setup, scope } = await AppSession.mountSession(layer, { width: 120, height: 34 })

  await AppSession.frameShowing(setup, "? help")
  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "Checkout.submit")

  const shared = await AppSession.inScope(scope, Deferred.await(store))

  const frames = await AppSession.inOrder(Array.range(1, 100), async (index) => {
    const arriving = Fixtures.span({ spanId: `span-${index}`, name: "job" })

    await AppSession.inScope(scope, shared.ingest(Fixtures.reported(arriving)))

    return AppSession.nextFrame(setup)
  })

  const counts = Array.map(frames, (frame) => Array.map([...frame.matchAll(/(\d+) spans/g)], (match) => match[1]))

  expect(Array.dedupe(Array.flatten(counts)).length).toBeGreaterThan(3)
  expect(Array.filter(counts, ([header, summary]) => header === undefined || header !== summary)).toEqual([])
})

test("a running span's time so far grows on screen while the Tree shows it", async () => {
  const started = `${DateTime.toEpochMillis(DateTime.nowUnsafe()) * 1_000_000}`

  const setup = await AppSession.startSession(
    tracing([Fixtures.span({ spanId: "busy", name: "Catalog.refresh", status: Fixtures.startedAt(started) })]),
    {
      width: 160,
      height: 40,
    },
  )

  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "· Catalog.refresh")

  const runningFor = () => compact(tree(setup))[3]
  const first = runningFor()

  const waitForChange = async (): Promise<string | undefined> => {
    await AppSession.press(setup, "g")

    return runningFor() === first ? waitForChange() : runningFor()
  }

  expect([first, await waitForChange()]).toEqual([
    expect.stringMatching(/^· Catalog\.refresh {2}[\d.]+(ns|µs|ms|s)\+ {2}RUNNING$/),
    expect.stringMatching(/^· Catalog\.refresh {2}[\d.]+(ns|µs|ms|s)\+ {2}RUNNING$/),
  ])
})

test("with 600 roots the table keeps the newest 500, and a span with 1100 children opens to its newest 1000 with an honest overflow line", async () => {
  const parent = Fixtures.someParent(Fixtures.spanJson({ spanId: "batch", name: "Batch.run" }))

  const crowded = [
    ...Array.makeBy(600, (index) =>
      Fixtures.span({
        spanId: `old-${index}`,
        traceId: `old-${index}`,
        name: "Poll",
        status: Fixtures.succeededBetween("0", "1000"),
      }),
    ),
    Fixtures.span({
      spanId: "batch",
      traceId: "batch",
      name: "Batch.run",
      status: Fixtures.succeededBetween("0", "5000000"),
    }),
    ...Array.makeBy(1100, (index) =>
      Fixtures.span({
        spanId: `item-${index}`,
        traceId: "batch",
        name: `Item.process`,
        status: Fixtures.succeededBetween(`${index}`, `${index + 1000}`),
        parent,
      }),
    ),
  ]

  const setup = await AppSession.startSession(tracing(crowded), { width: 160, height: 40 })

  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "rows 1–29 of 500")

  const roots = overflowLine(setup)

  await AppSession.press(setup, "l")

  const opened = overflowLine(setup)

  await AppSession.pressEach(setup, Array.replicate("j", 30))

  expect([roots, opened, overflowLine(setup), tree(setup)[0]]).toEqual([
    "rows 1–29 of 500 · ↓ 471 below · selected 1",
    "rows 1–29 of 1500 · ↓ 1471 below · selected 1",
    "rows 3–31 of 1500 · ↑ 2 above · ↓ 1469 below · selected 31",
    "all clients · 500 traces · 1500 spans · 0 failed · 0 running",
  ])
})
