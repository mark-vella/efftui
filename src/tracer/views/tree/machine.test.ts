import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as TestClock from "effect/testing/TestClock"

import { CommandRequest, CommandRequests, commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { spanStores } from "@efftui/testing/remote-session.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import {
  reported,
  someParent,
  span,
  spanEvent,
  spanJson,
  startedAt,
  succeededBetween,
} from "@efftui/tracer/fixtures.ts"
import { durationText } from "@efftui/tracer/span-text.ts"
import { createEffectActor, send, waitFor } from "@xstate/effect"
import type { EffectActor } from "@xstate/effect"

import { tracerMachine } from "./machine.ts"
import type { TracerEvent } from "./machine.ts"
import { tracerPane } from "./pane.ts"
import type { TracerPane } from "./pane.ts"
import { tracerSelected } from "./state.ts"

type TracerActor = EffectActor<typeof tracerMachine>

const shown = (pane: TracerPane) => Array.map(pane.rows, (row) => `${"  ".repeat(row.depth)}${row.label}`)

const selected = (pane: TracerPane) =>
  Array.get(pane.rows, pane.cursor).pipe(
    Option.map((row) => row.label),
    Option.getOrElse(() => "nothing"),
  )

const selectionOf = (actor: TracerActor) => tracerSelected(actor.getSnapshot().context)

const ingestAll = (messages: ReadonlyArray<SpanTree.Telemetry>) =>
  SpanStore.use((store) =>
    Effect.forEach(messages, (message) => store.ingest(reported(message)), { concurrency: 1, discard: true }),
  )

/** Sends `events`, then waits until the pane satisfies `settled`, since the actor handles events asynchronously. */
const after = (actor: TracerActor, events: ReadonlyArray<TracerEvent>, settled: (pane: TracerPane) => boolean) =>
  Effect.forEach(events, (event) => send(actor, event), { concurrency: 1, discard: true }).pipe(
    Effect.andThen(waitFor(actor, (snapshot) => settled(tracerPane(snapshot.context)), { timeout: "3 seconds" })),
    Effect.map((snapshot) => tracerPane(snapshot.context)),
  )

const presses = (count: number, type: "CURSOR.NEXT" | "CURSOR.PREV") =>
  Array.makeBy(count, (): TracerEvent => ({ type }))

const bodyFor = (rows: number): TracerEvent => ({ type: "VIEWPORT.RESIZED", columns: 80, rows: rows + 13 })

const startTracer = Effect.fnUntraced(function* (viewportRows: number, settled: (pane: TracerPane) => boolean) {
  const actor = yield* createEffectActor(tracerMachine)
  const pane = yield* after(actor, [bodyFor(viewportRows)], settled)

  return { actor, pane }
})

const rowCount = (count: number) => (pane: TracerPane) => pane.window.total === count

const detailsCopy = Effect.fnUntraced(function* (actor: TracerActor) {
  actor.send({ type: "DETAILS.COPY" })

  const request = yield* CommandRequests.use((requests) => requests.next)

  return CommandRequest.match(request, {
    Copy: (copyRequest) => Option.flatMap(copyRequest.selected, (selection) => selection.copy),
    Reveal: () => Option.none(),
    Export: () => Option.none(),
    SaveTheme: () => Option.none(),
    Failed: () => Option.none(),
  })
})

const roots = (count: number, first = 1) =>
  Array.makeBy(count, (index) => span({ spanId: `span-${index + first}`, name: `span-${index + first}` }))

const rootJson = spanJson({ spanId: "root", name: "request" })

const request = [
  span({ spanId: "root", name: "request", status: succeededBetween("1000", "9000") }),
  span({ spanId: "query", name: "db.query", parent: someParent(rootJson) }),
  spanEvent("root", "request received", "1500"),
]

const showsRows = (count: number) => (pane: TracerPane) => pane.rows.length === count

const pinned = (actor: TracerActor) => after(actor, presses(1, "CURSOR.NEXT"), (pane) => selected(pane) === "span-1")

const newerRoot = (actor: TracerActor) => ingestAll(roots(1, 3)).pipe(Effect.andThen(after(actor, [], rowCount(3))))

const whileHidden = <E>(actor: TracerActor, change: Effect.Effect<unknown, E, SpanStore>) =>
  after(actor, [{ type: "PANE.HIDDEN" }], () => actor.getSnapshot().matches({ pane: "hidden" })).pipe(
    Effect.andThen(change),
    Effect.andThen(after(actor, [{ type: "PANE.SHOWN" }], () => actor.getSnapshot().matches({ pane: "shown" }))),
  )

const newestEnds = (actor: TracerActor) =>
  ingestAll([span({ spanId: "span-2", name: "span-2", status: succeededBetween("1000", "9000") })]).pipe(
    Effect.andThen(
      after(actor, [], (pane) =>
        Array.some(pane.rows, (row) => row.spanId === "span-2" && SpanTree.SpanStatus.$is("Ended")(row.status)),
      ),
    ),
  )

for (const { where, layer } of spanStores) {
  describe(where, () => {
    const it = testEffect(Layer.mergeAll(layer, commandRequestsLayer))

    describe("tracerMachine", () => {
      it.live("spans already in the store show as collapsed roots, newest first, with the cursor on the first", () =>
        Effect.gen(function* () {
          yield* ingestAll(roots(3))

          const { pane } = yield* startTracer(20, showsRows(3))

          expect(shown(pane)).toEqual(["span-3", "span-2", "span-1"])
          expect(selected(pane)).toBe("span-3")
        }),
      )

      it.live("before any key is pressed, newer roots arrive at the top with the cursor on the newest", () =>
        Effect.gen(function* () {
          yield* ingestAll(roots(3))

          const { actor } = yield* startTracer(20, showsRows(3))

          yield* ingestAll(roots(2, 4))

          const pane = yield* after(actor, [], showsRows(5))

          expect(shown(pane)).toEqual(["span-5", "span-4", "span-3", "span-2", "span-1"])
          expect(selected(pane)).toBe("span-5")
        }),
      )

      it.live("before any key is pressed, a full pane keeps showing the newest roots as more arrive", () =>
        Effect.gen(function* () {
          yield* ingestAll(roots(10))

          const { actor } = yield* startTracer(4, rowCount(10))

          yield* ingestAll(roots(5, 11))

          const pane = yield* after(actor, [], rowCount(15))

          expect(shown(pane)).toEqual(["span-15", "span-14", "span-13", "span-12"])
          expect(selected(pane)).toBe("span-15")
          expect(pane.window).toEqual({ first: 0, shown: 4, total: 15, selected: Option.some(0) })
        }),
      )

      it.live("j then k back to the top row follows the newest root again as newer roots arrive", () =>
        Effect.gen(function* () {
          yield* ingestAll(roots(3))

          const { actor } = yield* startTracer(20, showsRows(3))

          yield* after(actor, presses(1, "CURSOR.NEXT"), (pane) => selected(pane) === "span-2")
          yield* after(actor, presses(1, "CURSOR.PREV"), (pane) => selected(pane) === "span-3")
          yield* ingestAll(roots(2, 4))

          const pane = yield* after(actor, [], showsRows(5))

          expect(shown(pane)).toEqual(["span-5", "span-4", "span-3", "span-2", "span-1"])
          expect(selected(pane)).toBe("span-5")
        }),
      )

      it.live("go to newest from deep in the list shows the newest roots and follows them as more arrive", () =>
        Effect.gen(function* () {
          yield* ingestAll(roots(10))

          const { actor } = yield* startTracer(4, rowCount(10))
          const deep = yield* after(actor, presses(8, "CURSOR.NEXT"), (pane) => selected(pane) === "span-2")

          expect(deep.window).toEqual({ first: 5, shown: 4, total: 10, selected: Option.some(8) })

          const newest = yield* after(actor, [{ type: "CURSOR.NEWEST" }], (pane) => selected(pane) === "span-10")

          expect(shown(newest)).toEqual(["span-10", "span-9", "span-8", "span-7"])

          yield* ingestAll(roots(5, 11))

          const pane = yield* after(actor, [], rowCount(15))

          expect(shown(pane)).toEqual(["span-15", "span-14", "span-13", "span-12"])
          expect(selected(pane)).toBe("span-15")
        }),
      )

      for (const opening of ["ROW.EXPAND", "ROW.TOGGLE"] as const) {
        it.live(`${opening} on the newest root keeps the cursor on that span while newer roots arrive above it`, () =>
          Effect.gen(function* () {
            yield* ingestAll(request)

            const { actor } = yield* startTracer(20, showsRows(1))

            yield* after(actor, [{ type: opening }], showsRows(2))
            yield* ingestAll([span({ spanId: "later", name: "later" })])

            const pane = yield* after(actor, [], showsRows(3))

            expect(shown(pane)).toEqual(["later", "request", "  db.query"])
            expect(selected(pane)).toBe("request")
          }),
        )
      }

      it.live("k back onto the expanded newest root keeps the cursor on it, and k again on the top row follows", () =>
        Effect.gen(function* () {
          yield* ingestAll(request)

          const { actor } = yield* startTracer(20, showsRows(1))

          yield* after(actor, [{ type: "ROW.EXPAND" }], showsRows(2))
          yield* after(actor, presses(1, "CURSOR.NEXT"), (pane) => selected(pane) === "db.query")
          yield* after(actor, presses(1, "CURSOR.PREV"), (pane) => selected(pane) === "request")
          yield* ingestAll([span({ spanId: "later", name: "later" })])

          const kept = yield* after(actor, [], showsRows(3))

          expect(shown(kept)).toEqual(["later", "request", "  db.query"])
          expect(selected(kept)).toBe("request")

          yield* after(actor, presses(1, "CURSOR.PREV"), (pane) => selected(pane) === "later")
          yield* ingestAll([span({ spanId: "newest", name: "newest" })])

          const following = yield* after(actor, [], showsRows(4))

          expect(selected(following)).toBe("newest")
        }),
      )

      it.live("k on the expanded newest root follows the newest root as newer roots arrive", () =>
        Effect.gen(function* () {
          yield* ingestAll(request)

          const { actor } = yield* startTracer(20, showsRows(1))

          yield* after(actor, [{ type: "ROW.EXPAND" }, ...presses(1, "CURSOR.PREV")], showsRows(2))
          yield* ingestAll([span({ spanId: "later", name: "later" })])

          const pane = yield* after(actor, [], showsRows(3))

          expect(shown(pane)).toEqual(["later", "request", "  db.query"])
          expect(selected(pane)).toBe("later")
        }),
      )

      it.live(
        "h from a child span back to the expanded newest root keeps the cursor on it while newer roots arrive",
        () =>
          Effect.gen(function* () {
            yield* ingestAll(request)

            const { actor } = yield* startTracer(20, showsRows(1))

            yield* after(actor, [{ type: "ROW.EXPAND" }], showsRows(2))
            yield* after(actor, presses(1, "CURSOR.NEXT"), (pane) => selected(pane) === "db.query")
            yield* after(actor, [{ type: "ROW.COLLAPSE" }], (pane) => selected(pane) === "request")
            yield* ingestAll([span({ spanId: "later", name: "later" })])

            const pane = yield* after(actor, [], showsRows(3))

            expect(shown(pane)).toEqual(["later", "request", "  db.query"])
            expect(selected(pane)).toBe("request")
          }),
      )

      it.live("expand on the selected span shows its child spans, and collapse hides them again", () =>
        Effect.gen(function* () {
          yield* ingestAll(request)

          const { actor } = yield* startTracer(20, showsRows(1))
          const expanded = yield* after(actor, [{ type: "ROW.EXPAND" }], showsRows(2))

          expect(shown(expanded)).toEqual(["request", "  db.query"])

          const collapsed = yield* after(actor, [{ type: "ROW.COLLAPSE" }], showsRows(1))

          expect(shown(collapsed)).toEqual(["request"])
        }),
      )

      it.live("toggle expands a collapsed row and collapses an expanded one, and does nothing on a leaf", () =>
        Effect.gen(function* () {
          yield* ingestAll(request)

          const { actor } = yield* startTracer(20, showsRows(1))
          const opened = yield* after(actor, [{ type: "ROW.TOGGLE" }], showsRows(2))

          const onLeaf = yield* after(
            actor,
            [...presses(1, "CURSOR.NEXT"), { type: "ROW.TOGGLE" }],
            (pane) => pane.cursor === 1,
          )

          const closed = yield* after(actor, [...presses(1, "CURSOR.PREV"), { type: "ROW.TOGGLE" }], showsRows(1))

          expect([shown(opened), shown(onLeaf), shown(closed)]).toEqual([
            ["request", "  db.query"],
            ["request", "  db.query"],
            ["request"],
          ])
        }),
      )

      it.live("collapse on a row that is not expanded moves the cursor to its parent", () =>
        Effect.gen(function* () {
          yield* ingestAll(request)

          const { actor } = yield* startTracer(20, showsRows(1))

          const onChild = yield* after(
            actor,
            [{ type: "ROW.EXPAND" }, ...presses(1, "CURSOR.NEXT")],
            (pane) => pane.cursor === 1,
          )

          expect(selected(onChild)).toBe("db.query")

          const onParent = yield* after(actor, [{ type: "ROW.COLLAPSE" }], (pane) => pane.cursor === 0)

          expect(selected(onParent)).toBe("request")
          expect(onParent.window.total).toBe(2)
        }),
      )

      it.live("the cursor stays on its span while newer roots arrive above it", () =>
        Effect.gen(function* () {
          yield* ingestAll(roots(3))

          const { actor } = yield* startTracer(20, showsRows(3))

          yield* after(actor, presses(1, "CURSOR.NEXT"), (pane) => pane.cursor === 1)
          yield* ingestAll([span({ spanId: "span-4", name: "span-4" }), span({ spanId: "span-5", name: "span-5" })])

          const pane = yield* after(actor, [], showsRows(5))

          expect(shown(pane)).toEqual(["span-5", "span-4", "span-3", "span-2", "span-1"])
          expect(selected(pane)).toBe("span-2")
        }),
      )

      it.live(
        "moving the cursor past the last visible row scrolls the window with it, and back up past the first",
        () =>
          Effect.gen(function* () {
            yield* ingestAll(roots(10))

            const { actor } = yield* startTracer(4, rowCount(10))
            const scrolledDown = yield* after(actor, presses(5, "CURSOR.NEXT"), (pane) => selected(pane) === "span-5")

            expect(shown(scrolledDown)).toEqual(["span-8", "span-7", "span-6", "span-5"])

            const scrolledUp = yield* after(actor, presses(4, "CURSOR.PREV"), (pane) => selected(pane) === "span-9")

            expect(shown(scrolledUp)).toEqual(["span-9", "span-8", "span-7", "span-6"])
          }),
      )

      it.live("shrinking the pane under a cursor on its bottom row scrolls the rows so the cursor stays visible", () =>
        Effect.gen(function* () {
          yield* ingestAll(roots(10))

          const { actor } = yield* startTracer(4, rowCount(10))
          const onBottomRow = yield* after(actor, presses(3, "CURSOR.NEXT"), (pane) => selected(pane) === "span-7")

          expect(shown(onBottomRow)).toEqual(["span-10", "span-9", "span-8", "span-7"])

          const shrunk = yield* after(actor, [bodyFor(3)], showsRows(3))

          expect(shown(shrunk)).toEqual(["span-9", "span-8", "span-7"])
          expect(selected(shrunk)).toBe("span-7")
        }),
      )

      it.live("reset also forgets expanded rows, so a span arriving again after it shows collapsed", () =>
        Effect.gen(function* () {
          yield* ingestAll(request)

          const { actor } = yield* startTracer(20, showsRows(1))

          yield* after(actor, [{ type: "ROW.EXPAND" }], showsRows(2))
          yield* after(actor, [{ type: "TRACER.RESET" }], rowCount(0))
          yield* ingestAll(request)

          const pane = yield* after(actor, [], (current) => current.window.total > 0)

          expect(shown(pane)).toEqual(["request"])
        }),
      )

      it.live("reset empties the store and the pane, and spans arriving afterwards start a fresh tree", () =>
        Effect.gen(function* () {
          yield* ingestAll(roots(3))

          const { actor } = yield* startTracer(20, showsRows(3))
          const store = yield* SpanStore

          yield* after(actor, [{ type: "TRACER.RESET" }], rowCount(0))

          const cleared = yield* store.tree

          yield* ingestAll([span({ spanId: "after", name: "after" })])

          const refilled = yield* after(actor, [], showsRows(1))

          expect(cleared.roots).toEqual([])
          expect(shown(refilled)).toEqual(["after"])
        }),
      )

      it.live("the selected span offers its span ID to copy and says Effect v4 sends no location to reveal", () =>
        Effect.gen(function* () {
          yield* ingestAll(request)

          const { actor } = yield* startTracer(20, showsRows(1))

          expect(selectionOf(actor)).toEqual(
            Option.some({
              copy: Option.some({ name: "the span ID of request", text: "root" }),
              location: Result.fail("request has no usable source location in its reported attributes"),
            }),
          )
        }),
      )

      it.live("copy and reveal sent right after a cursor move request the row the cursor moved to, in order", () =>
        Effect.gen(function* () {
          yield* ingestAll(roots(2))

          const { actor } = yield* startTracer(20, showsRows(2))
          const selection = yield* CommandRequests

          actor.send({ type: "CURSOR.NEXT" })
          actor.send({ type: "VALUE.COPY" })
          actor.send({ type: "LOCATION.REVEAL" })

          const span1 = Option.some({
            copy: Option.some({ name: "the span ID of span-1", text: "span-1" }),
            location: Result.fail("span-1 has no usable source location in its reported attributes"),
          })

          expect([yield* selection.next, yield* selection.next]).toEqual([
            CommandRequest.cases.Copy.make({ selected: span1 }),
            CommandRequest.cases.Reveal.make({ selected: span1 }),
          ])
        }),
      )

      it.live(
        "the details cursor walks every line, and the ids, attributes and events each copy their whole value",
        () =>
          Effect.gen(function* () {
            yield* ingestAll([
              span({ spanId: "root", name: "request", attributes: `[["http.query","a\\nb"]]` }),
              spanEvent("root", "request received", "1500"),
            ])

            const { actor } = yield* startTracer(20, showsRows(1))
            const copies = []

            for (const _ of Array.range(1, 16)) {
              const copy = yield* detailsCopy(actor)

              copies.push(copy)
              yield* after(actor, [{ type: "DETAILS.SCROLL_DOWN" }], () => true)
            }

            const lastCopy = yield* detailsCopy(actor)

            copies.push(lastCopy)

            expect([copies.length, Array.getSomes(copies)]).toEqual([
              17,
              [
                { name: "the trace ID of request", text: "trace-1" },
                { name: "the span ID of request", text: "root" },
                { name: "http.query", text: "a\nb" },
                { name: "the event request received", text: "request received  effect.logLevel=INFO" },
                { name: "effect.logLevel", text: "INFO" },
                { name: "effect.logLevel", text: "INFO" },
              ],
            ])
          }),
      )

      it.live("the details cursor moves without moving the span cursor, and starts over on another span", () =>
        Effect.gen(function* () {
          yield* ingestAll(roots(2))

          const { actor } = yield* startTracer(20, showsRows(2))

          const moved = yield* after(actor, [{ type: "DETAILS.SCROLL_DOWN" }], (pane) =>
            Option.contains(pane.detailsCursor, 1),
          )

          const otherSpan = yield* after(actor, presses(1, "CURSOR.NEXT"), (pane) => selected(pane) === "span-1")

          expect([selected(moved), moved.detailsCursor, otherSpan.detailsCursor]).toEqual([
            "span-2",
            Option.some(1),
            Option.some(0),
          ])
        }),
      )

      it.live("a span whose trace attribute reads name (path:line:column) offers that source location", () =>
        Effect.gen(function* () {
          yield* ingestAll([
            span({
              spanId: "located",
              name: "located",
              attributes: `[["@effect/devtools/trace","main (/srv/app/src/main.ts:12:3)"]]`,
            }),
          ])

          const { actor } = yield* startTracer(20, showsRows(1))

          expect(Option.map(selectionOf(actor), (row) => row.location)).toEqual(
            Option.some(Result.succeed({ path: "/srv/app/src/main.ts", line: 12, column: 3 })),
          )
        }),
      )

      for (const { form, trace } of [
        { form: "without the name and parentheses", trace: "src/app.ts:12:3" },
        { form: "with line 0", trace: "main (src/app.ts:0:3)" },
        { form: "with no column", trace: "main (src/app.ts:12)" },
      ]) {
        it.live(`a trace attribute ${form} counts as no source location`, () =>
          Effect.gen(function* () {
            yield* ingestAll([
              span({ spanId: "vague", name: "vague", attributes: `[["@effect/devtools/trace","${trace}"]]` }),
            ])

            const { actor } = yield* startTracer(20, showsRows(1))

            expect(Option.map(selectionOf(actor), (row) => row.location)).toEqual(
              Option.some(Result.fail("vague has no usable source location in its reported attributes")),
            )
          }),
        )
      }

      it.live("an empty tracer has nothing selected", () =>
        Effect.gen(function* () {
          const { actor } = yield* startTracer(20, showsRows(0))

          expect(selectionOf(actor)).toEqual(Option.none())
        }),
      )

      it.effect("while shown, a visible running span's time ticks with the clock, and once hidden it stops", () =>
        Effect.gen(function* () {
          yield* ingestAll([span({ spanId: "busy", name: "busy", status: startedAt("0") })])

          const actor = yield* createEffectActor(tracerMachine)

          yield* send(actor, bodyFor(5))
          yield* send(actor, { type: "PANE.SHOWN" })
          yield* TestClock.adjust("150 millis")
          yield* waitFor(actor, ({ context }) => tracerPane(context).window.total === 1)
          yield* TestClock.adjust("2 seconds")

          const ticking = yield* waitFor(actor, ({ context }) => context.now >= 2_000_000_000n)

          const runningFor = Option.map(Array.head(tracerPane(ticking.context).rows), (row) =>
            durationText(row.status, ticking.context.now),
          )

          yield* send(actor, { type: "PANE.HIDDEN" })

          const hidden = yield* waitFor(actor, (snapshot) => snapshot.matches({ pane: "hidden" }))

          yield* TestClock.adjust("2 seconds")

          expect([Option.map(runningFor, (text) => text.endsWith("s+")), actor.getSnapshot().context.now]).toEqual([
            Option.some(true),
            hidden.context.now,
          ])
        }),
      )
    })

    const detailsPresses = Array.makeBy(8, (): TracerEvent => ({ type: "DETAILS.SCROLL_DOWN" }))

    const scrollCases = [
      {
        change: "j selects another span",
        subject: "changes",
        pin: false,
        apply: pinned,
        selects: "span-1",
        cursorLine: 0,
      },
      {
        change: "a newer root arrives while the newest is followed",
        subject: "changes",
        pin: false,
        apply: newerRoot,
        selects: "span-3",
        cursorLine: 0,
      },
      {
        change: "a newer root arrives above the selected span",
        subject: "stays",
        pin: true,
        apply: newerRoot,
        selects: "span-1",
        cursorLine: 11,
      },
      {
        change: "the followed newest span ends",
        subject: "stays",
        pin: false,
        apply: newestEnds,
        selects: "span-2",
        cursorLine: 10,
      },
      {
        change: "a newer root arrives while the newest is followed and the pane is hidden",
        subject: "changes",
        pin: false,
        apply: (actor: TracerActor) => whileHidden(actor, newerRoot(actor)),
        selects: "span-3",
        cursorLine: 0,
      },
      {
        change: "a newer root arrives above the selected span while the pane is hidden",
        subject: "stays",
        pin: true,
        apply: (actor: TracerActor) => whileHidden(actor, newerRoot(actor)),
        selects: "span-1",
        cursorLine: 11,
      },
    ]

    describe("tracerMachine details", () => {
      for (const { change, subject, pin, apply, selects, cursorLine } of scrollCases) {
        it.live(`the details cursor ${subject === "changes" ? "starts over" : "stays put"} when ${change}`, () =>
          Effect.gen(function* () {
            yield* ingestAll(roots(2))

            const { actor } = yield* startTracer(8, showsRows(2))

            yield* after(actor, [{ type: "PANE.SHOWN" }], () => actor.getSnapshot().matches({ pane: "shown" }))

            if (pin) {
              yield* pinned(actor)
            }

            yield* Effect.forEach(detailsPresses, (event) => send(actor, event), { concurrency: 1, discard: true })

            const scrolled = tracerPane(
              (yield* waitFor(actor, ({ context }) => context.details.line === detailsPresses.length)).context,
            )

            yield* apply(actor)

            const pane = tracerPane(actor.getSnapshot().context)

            expect([scrolled.detailsTop, selected(pane), pane.detailsCursor, pane.detailsTop]).toEqual([
              6,
              selects,
              Option.some(cursorLine),
              subject === "changes" ? 0 : 6,
            ])
          }),
        )
      }
    })
  })
}
