import { describe, expect, setDefaultTimeout, test } from "bun:test"
import * as Array from "effect/Array"
import * as Clock from "effect/Clock"
import * as DateTime from "effect/DateTime"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Scope from "effect/Scope"

import type { AppLayer } from "@efftui/app/runtime.ts"
import { terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import { appConfigTestLayer, appLayerOn, appLayerWith } from "@efftui/testing/app-layer.ts"
import {
  frameShowing,
  inOrder,
  inScope,
  noticeRow,
  press,
  pressEach,
  startSession,
} from "@efftui/testing/app-session.ts"
import { framedRows } from "@efftui/testing/frames.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import type * as SpanTree from "@efftui/tracer/SpanTree.ts"
import {
  checkoutTraces,
  eventWith,
  someParent,
  span,
  spanJson,
  startedAt,
  succeededBetween,
  reported,
  wireJson,
} from "@efftui/tracer/fixtures.ts"
import type { RGBA } from "@opentui/core"
import type { TestRendererSetup } from "@opentui/core/testing"

Duration.seconds(15).pipe(Duration.toMillis, setDefaultTimeout)

const ingesting = (spans: ReadonlyArray<SpanTree.Telemetry>) =>
  Layer.effectDiscard(
    SpanStore.use((store) =>
      Effect.forEach(spans, (message) => store.ingest(reported(message)), { concurrency: 1, discard: true }),
    ),
  )

const tracing = (spans: ReadonlyArray<SpanTree.Telemetry>, layer: AppLayer = appLayerOn(0)): AppLayer =>
  ingesting(spans).pipe(Layer.provideMerge(layer))

const monotonicNanos = () => inScope(Scope.makeUnsafe(), Clock.monotonicTimeNanos)

const tree = (setup: TestRendererSetup) => framedRows(setup, "Tree · newest first")

const details = (setup: TestRendererSetup) => framedRows(setup, "Selected span")

const compact = (rows: ReadonlyArray<string>) => Array.map(rows, (row) => row.replaceAll(/(\S) {2,}/g, "$1  "))

const overflowLine = (setup: TestRendererSetup) =>
  Option.getOrElse(
    Array.findFirst(tree(setup), (row) => row.startsWith("rows ")),
    () => "",
  )

const borderColors = (setup: TestRendererSetup) =>
  Array.flatMap(setup.captureSpans().lines, (line) =>
    Array.flatMap(line.spans, (drawn) => (drawn.text.startsWith("┌") ? [drawn.fg.toInts()] : [])),
  )

type Rgba = ReturnType<RGBA["toInts"]>

const accent: Rgba = [122, 162, 247, 255]

const idle: Rgba = [54, 57, 77, 255]

const showDeclinedPayment = async (width: number, height: number, layer: AppLayer = tracing(checkoutTraces(40))) => {
  const setup = await startSession(layer, { width, height })

  await press(setup, "]")
  await frameShowing(setup, "Checkout.submit")
  await press(setup, "j")
  await press(setup, "l")
  await press(setup, "j")
  await frameShowing(setup, "payment-39")

  return setup
}

describe("the Tracer's Tree view", () => {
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

    const setup = await startSession(
      tracing(
        [
          span({
            spanId: "pay",
            traceId,
            name: "pay",
            status: succeededBetween("1000", "2000"),
            attributes: wireJson([["note", note]]),
          }),
        ],
        appLayerOn(0, terminalRecordingLayer(copies)),
      ),
      { width: 120, height: 35 },
    )

    await press(setup, "]")
    await frameShowing(setup, "note")

    const shown = compact(details(setup))
    const noteRow = Option.getOrThrow(Array.findFirst(shown, (row) => row.startsWith("note  ")))
    const kept = noteRow.slice("note  ".length, -" …".length)
    const stops = Array.filter(shown, (row) => row !== "")

    await press(setup, "TAB")

    await pressEach(setup, Array.replicate("j", stops.indexOf(noteRow)))

    await press(setup, "y")
    await frameShowing(setup, "Copied")

    expect(shown).toContain(`trace  ${traceId}`)
    expect(noteRow).toEndWith(" …")
    expect([note.startsWith(kept), note.charAt(kept.length)]).toEqual([true, " "])
    expect(Ref.getUnsafe(copies)).toEqual([note])
  })

  test("at 120 x 35 an id or value longer than 512 characters ends after a whole token with the mark, and y copies it whole", async () => {
    const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
    const traceId = `a${"\u0301".repeat(511)}TAIL`
    const note = `trace x${"\u0301".repeat(300)} span y${"\u0300".repeat(300)} end`

    const setup = await startSession(
      tracing(
        [
          span({
            spanId: "pay",
            traceId,
            name: "pay",
            status: succeededBetween("1000", "2000"),
            attributes: wireJson([["note", note]]),
          }),
        ],
        appLayerOn(0, terminalRecordingLayer(copies)),
      ),
      { width: 120, height: 35 },
    )

    await press(setup, "]")
    await frameShowing(setup, "note")

    const shown = compact(details(setup))
    const noteRow = Option.getOrThrow(Array.findFirst(shown, (row) => row.startsWith("note  ")))
    const stops = Array.filter(shown, (row) => row !== "")

    await press(setup, "TAB")

    await pressEach(setup, Array.replicate("j", stops.indexOf(noteRow)))

    await press(setup, "y")
    await frameShowing(setup, "Copied")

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

    const setup = await startSession(
      tracing(
        [
          span({
            spanId: "pay",
            name: "pay",
            status: succeededBetween("1000", "2000"),
            attributes: wireJson([
              ["note", note],
              ["blob", blob],
            ]),
          }),
          eventWith({ spanId: "pay", name: "chunk", startTime: "1500", attributes: wireJson({ detail }) }),
        ],
        appLayerOn(0, terminalRecordingLayer(copies)),
      ),
      { width: 160, height: 40 },
    )

    await press(setup, "]")
    await frameShowing(setup, "detail")

    const stops = Array.filter(compact(details(setup)), (row) => row !== "")
    const rowOf = (label: string) => Option.getOrThrow(Array.findFirst(stops, (row) => row.startsWith(`${label}  `)))
    const rows = Array.map(["note", "blob", "detail"], rowOf)
    const targets = Array.map(rows, (row) => stops.indexOf(row))

    await press(setup, "TAB")

    await inOrder(
      Array.zip(Array.zip([0, ...targets], targets), ["note", "blob", "detail"]),
      async ([[from, to], label]) => {
        await pressEach(setup, Array.replicate("j", to - from))
        await press(setup, "y")
        await frameShowing(setup, `Copied ${label}`)
      },
    )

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

    const setup = await startSession(
      tracing([span({ spanId: "pay", traceId, name: "pay", status: succeededBetween("1000", "2000") })]),
      { width: 160, height: 40 },
    )

    const start = await monotonicNanos()

    await press(setup, "]")
    await frameShowing(setup, "trace  head …")
    await press(setup, "TAB")

    const borders = borderColors(setup)
    const elapsed = Duration.nanos((await monotonicNanos()) - start)

    expect(compact(details(setup))).toContain("trace  head …")
    expect(borders).toContainEqual(accent)
    expect(Duration.toMillis(elapsed)).toBeLessThan(1000)
  })

  test("the narrow summary names the key that is bound to the next pane", async () => {
    const layer = tracing(checkoutTraces(40), appLayerWith(appConfigTestLayer({ keybinds: { pane_next: "ctrl+o" } })))
    const setup = await showDeclinedPayment(80, 24, layer)

    expect(details(setup).at(-1)).toBe("2 attributes · 2 events · ctrl+o details")
  })

  test("tab gives the details the accent and every fact, j moves its cursor without moving the span cursor, and y copies that line", async () => {
    const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])

    const setup = await showDeclinedPayment(
      80,
      24,
      tracing(checkoutTraces(40), appLayerOn(0, terminalRecordingLayer(copies))),
    )

    const onMain = borderColors(setup)

    await press(setup, "TAB")

    const focused = borderColors(setup)
    const firstLine = details(setup)[0]

    await pressEach(setup, Array.replicate("j", 22))

    await press(setup, "y")
    await frameShowing(setup, "Copied")

    const copiedNotice = noticeRow(setup)

    await press(setup, "TAB", { shift: true })
    await press(setup, "y")
    await frameShowing(setup, "Copied the span ID")

    expect([onMain, focused, borderColors(setup)]).toEqual([
      [accent, idle],
      [idle, accent],
      [accent, idle],
    ])
    expect([firstLine, copiedNotice]).toEqual(["Payment.authorize", " Copied payment.method: card"])
    expect(Ref.getUnsafe(copies)).toEqual(["card", "payment-39"])
  })

  test("at 80 x 24 the details cursor reaches p50, p95 and p99 and walks back to the outcome, leaving the span cursor alone", async () => {
    const setup = await startSession(tracing(checkoutTraces(40)), { width: 80, height: 24 })

    await press(setup, "]")
    await frameShowing(setup, "rows 1–6 of 40")

    const table = tree(setup)

    await press(setup, "TAB")

    await pressEach(setup, Array.replicate("j", 8))

    const atP99 = compact(details(setup))

    await pressEach(setup, Array.replicate("k", 8))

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
      span({ spanId: "upload", name: "upload", status: succeededBetween("1000", "9000") }),
      eventWith({
        spanId: "upload",
        name: "chunk",
        startTime: "1500",
        attributes: wireJson({ payload, note: "first\nsecond" }),
      }),
    ]

    const setup = await startSession(tracing(traced, appLayerOn(0, terminalRecordingLayer(copies))), {
      width: 80,
      height: 24,
    })

    await press(setup, "]")
    await frameShowing(setup, "upload")
    await press(setup, "TAB")

    await pressEach(setup, Array.replicate("j", 30))

    await press(setup, "y")
    await frameShowing(setup, "Copied note")
    await press(setup, "k")
    await press(setup, "y")
    await frameShowing(setup, "Copied payload")
    await press(setup, "k")
    await press(setup, "y")
    await frameShowing(setup, "Copied the event chunk")

    expect(Ref.getUnsafe(copies)).toEqual(["first\nsecond", payload, `chunk  payload=${payload}, note=first\nsecond`])
  })

  test.each([
    { view: "Operations", keys: ["v"], details: "Selected operation" },
    { view: "Heatmap", keys: ["v", "v"], details: "Selected cell" },
  ] as const)("tab moves the accent to $details and shift+tab moves it back", async ({ keys, details: title }) => {
    const setup = await startSession(tracing(checkoutTraces(5)), { width: 160, height: 40 })

    await press(setup, "]")
    await frameShowing(setup, "Checkout.submit")

    await pressEach(setup, keys)

    await frameShowing(setup, `┌─ ${title} ─`)

    const before = borderColors(setup)

    await press(setup, "TAB")

    const focused = borderColors(setup)

    await press(setup, "TAB", { shift: true })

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
              Effect.forEach(checkoutTraces(3), (message) => store.ingest(reported(message)), {
                concurrency: 1,
                discard: true,
              }),
            ),
          ),
        ),
      ),
    )

    const setup = await startSession(later.pipe(Layer.provideMerge(tracing([]))), { width: 160, height: 40 })

    await press(setup, "]")
    await frameShowing(setup, "No spans yet.")

    const empty = [tree(setup)[0], details(setup)[0]]

    Deferred.doneUnsafe(arrives, Effect.void)
    await frameShowing(setup, "checkout-3")

    expect(empty).toEqual(["all clients · 0 traces · 0 spans · 0 failed · 0 running", "No span selected."])
    expect([tree(setup)[0], compact(tree(setup))[3], ...details(setup).slice(0, 2)]).toEqual([
      "all clients · 3 traces · 15 spans · 2 failed · 0 running",
      "▸ Checkout.submit  203.00ms  FAILED",
      "Checkout.submit",
      "FAILED · 203.00ms · PaymentDeclined",
    ])
  })

  test("a running span's time so far grows on screen while the Tree shows it", async () => {
    const started = `${DateTime.toEpochMillis(DateTime.nowUnsafe()) * 1_000_000}`

    const setup = await startSession(
      tracing([span({ spanId: "busy", name: "Catalog.refresh", status: startedAt(started) })]),
      {
        width: 160,
        height: 40,
      },
    )

    await press(setup, "]")
    await frameShowing(setup, "· Catalog.refresh")

    const runningFor = () => compact(tree(setup))[3]
    const first = runningFor()

    const waitForChange = async (): Promise<string | undefined> => {
      await press(setup, "g")

      return runningFor() === first ? waitForChange() : runningFor()
    }

    expect([first, await waitForChange()]).toEqual([
      expect.stringMatching(/^· Catalog\.refresh {2}[\d.]+(ns|µs|ms|s)\+ {2}RUNNING$/),
      expect.stringMatching(/^· Catalog\.refresh {2}[\d.]+(ns|µs|ms|s)\+ {2}RUNNING$/),
    ])
  })

  test("with 600 roots the table keeps the newest 500, and a span with 1100 children opens to its newest 1000 with an honest overflow line", async () => {
    const parent = someParent(spanJson({ spanId: "batch", name: "Batch.run" }))

    const crowded = [
      ...Array.makeBy(600, (index) =>
        span({ spanId: `old-${index}`, traceId: `old-${index}`, name: "Poll", status: succeededBetween("0", "1000") }),
      ),
      span({ spanId: "batch", traceId: "batch", name: "Batch.run", status: succeededBetween("0", "5000000") }),
      ...Array.makeBy(1100, (index) =>
        span({
          spanId: `item-${index}`,
          traceId: "batch",
          name: `Item.process`,
          status: succeededBetween(`${index}`, `${index + 1000}`),
          parent,
        }),
      ),
    ]

    const setup = await startSession(tracing(crowded), { width: 160, height: 40 })

    await press(setup, "]")
    await frameShowing(setup, "rows 1–29 of 500")

    const roots = overflowLine(setup)

    await press(setup, "l")

    const opened = overflowLine(setup)

    await pressEach(setup, Array.replicate("j", 30))

    expect([roots, opened, overflowLine(setup), tree(setup)[0]]).toEqual([
      "rows 1–29 of 500 · ↓ 471 below · selected 1",
      "rows 1–29 of 1500 · ↓ 1471 below · selected 1",
      "rows 3–31 of 1500 · ↑ 2 above · ↓ 1469 below · selected 31",
      "all clients · 500 traces · 1500 spans · 0 failed · 0 running",
    ])
  })
})
