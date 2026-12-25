import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Latch from "effect/Latch"
import * as Layer from "effect/Layer"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Result from "effect/Result"
import * as TestClock from "effect/testing/TestClock"
import * as TestHost from "effect/ui/testing/TestHost"

import * as CommandRequests from "@efftui/commands/CommandRequests.ts"
import type { CommandId } from "@efftui/keymap/keybind.ts"
import * as TestComponent from "@efftui/testing/component.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { spanStores } from "@efftui/testing/remote-session.ts"
import { SpanStore, spanStoreLayer } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import * as Fixtures from "@efftui/tracer/fixtures.ts"
import { durationText } from "@efftui/tracer/span-text.ts"

import * as TracerPane from "./TracerPane.ts"
import { tracerPane } from "./pane.ts"
import type { TracerPane as TracerPaneView } from "./pane.ts"
import { tracerSelected } from "./state.ts"

const mountPane = TestHost.mount(TracerPane.TracerPane, { focus: "main", active: true })

type MountedPane = Effect.Success<typeof mountPane>

const shown = (pane: TracerPaneView) => Array.map(pane.rows, (row) => `${"  ".repeat(row.depth)}${row.label}`)

const selected = (pane: TracerPaneView) =>
  Array.get(pane.rows, pane.cursor).pipe(
    Option.map((row) => row.label),
    Option.getOrElse(() => "nothing"),
  )

const selectionOf = (mounted: MountedPane) => tracerSelected(TestComponent.modelOf(mounted))

const ingestAll = (messages: ReadonlyArray<SpanTree.Telemetry>) =>
  SpanStore.use((store) =>
    Effect.forEach(messages, (message) => store.ingest(Fixtures.reported(message)), { concurrency: 1, discard: true }),
  )

/** Presses the keys of `commands`, then waits until the pane satisfies `settled`. */
const after = (mounted: MountedPane, commands: ReadonlyArray<CommandId>, settled: (pane: TracerPaneView) => boolean) =>
  TestComponent.press(...commands).pipe(
    Effect.andThen(TestComponent.reach(mounted, (model) => settled(tracerPane(model)))),
    Effect.map(tracerPane),
  )

const presses = (count: number, command: CommandId) => Array.makeBy(count, () => command)

const resizeBody = (mounted: MountedPane, rows: number) =>
  Effect.sync(() => mounted.send(TracerPane.TracerMessage.ResizedBody({ body: { columns: 80, rows: rows + 13 } })))

const startTracer = Effect.fnUntraced(function* (viewportRows: number, settled: (pane: TracerPaneView) => boolean) {
  const mounted = yield* mountPane

  yield* resizeBody(mounted, viewportRows)

  const pane = yield* after(mounted, [], settled)

  return { mounted, pane }
})

const rowCount = (count: number) => (pane: TracerPaneView) => pane.window.total === count

const detailsCopy = Effect.fnUntraced(function* (mounted: MountedPane) {
  mounted.setProps({ focus: "details", active: true })
  yield* TestComponent.press("selection.copy")

  const request = yield* CommandRequests.CommandRequests.use((requests) => requests.next)

  return CommandRequests.CommandRequest.match(request, {
    Copy: (copyRequest) => Option.flatMap(copyRequest.selected, (selection) => selection.copy),
    Reveal: () => Option.none(),
    Export: () => Option.none(),
    SaveTheme: () => Option.none(),
    Failed: () => Option.none(),
  })
})

const roots = (count: number, first = 1) =>
  Array.makeBy(count, (index) => Fixtures.span({ spanId: `span-${index + first}`, name: `span-${index + first}` }))

const rootJson = Fixtures.spanJson({ spanId: "root", name: "request" })

const request = [
  Fixtures.span({ spanId: "root", name: "request", status: Fixtures.succeededBetween("1000", "9000") }),
  Fixtures.span({ spanId: "query", name: "db.query", parent: Fixtures.someParent(rootJson) }),
  Fixtures.spanEvent("root", "request received", "1500"),
]

const showsRows = (count: number) => (pane: TracerPaneView) => pane.rows.length === count

const pinned = (mounted: MountedPane) =>
  after(mounted, presses(1, "tracer.next"), (pane) => selected(pane) === "span-1")

const newerRoot = (mounted: MountedPane) => ingestAll(roots(1, 3)).pipe(Effect.andThen(after(mounted, [], rowCount(3))))

const whileHidden = <E, R>(mounted: MountedPane, change: Effect.Effect<unknown, E, R>) =>
  Effect.sync(() => mounted.setProps({ focus: "main", active: false })).pipe(
    Effect.andThen(TestComponent.reach(mounted, () => true)),
    Effect.andThen(change),
    Effect.andThen(Effect.sync(() => mounted.setProps({ focus: "main", active: true }))),
    Effect.andThen(TestComponent.reach(mounted, () => true)),
  )

const newestEnds = (mounted: MountedPane) =>
  ingestAll([
    Fixtures.span({ spanId: "span-2", name: "span-2", status: Fixtures.succeededBetween("1000", "9000") }),
  ]).pipe(
    Effect.andThen(
      after(mounted, [], (pane) =>
        Array.some(pane.rows, (row) => row.spanId === "span-2" && SpanTree.SpanStatus.$is("Ended")(row.status)),
      ),
    ),
  )

const itInProcess = testEffect(
  Layer.mergeAll(spanStoreLayer, CommandRequests.commandRequestsLayer).pipe(
    Layer.provideMerge(TestComponent.componentHost),
  ),
)

itInProcess.live("a reset pressed again while the first one runs asks the store only once", () =>
  Effect.gen(function* () {
    const store = yield* SpanStore
    const resets = yield* Ref.make(0)
    const finishes = yield* Latch.make(false)

    const heldReset = Ref.update(resets, Number.increment).pipe(
      Effect.andThen(finishes.await),
      Effect.andThen(store.reset),
    )

    yield* ingestAll(roots(3))

    const { mounted } = yield* startTracer(20, showsRows(3)).pipe(
      Effect.provideService(SpanStore, SpanStore.of({ ...store, reset: heldReset })),
    )

    yield* TestComponent.press("tracer.reset", "tracer.reset")
    yield* finishes.open
    yield* after(mounted, [], rowCount(0))

    const asked = yield* Ref.get(resets)

    expect(asked).toBe(1)
  }),
)

for (const { where, layer } of spanStores) {
  describe(where, () => {
    const it = testEffect(
      Layer.mergeAll(layer, CommandRequests.commandRequestsLayer).pipe(Layer.provideMerge(TestComponent.componentHost)),
    )

    describe("tracer pane", () => {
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

          const { mounted } = yield* startTracer(20, showsRows(3))

          yield* ingestAll(roots(2, 4))

          const pane = yield* after(mounted, [], showsRows(5))

          expect(shown(pane)).toEqual(["span-5", "span-4", "span-3", "span-2", "span-1"])
          expect(selected(pane)).toBe("span-5")
        }),
      )

      it.live("before any key is pressed, a full pane keeps showing the newest roots as more arrive", () =>
        Effect.gen(function* () {
          yield* ingestAll(roots(10))

          const { mounted } = yield* startTracer(4, rowCount(10))

          yield* ingestAll(roots(5, 11))

          const pane = yield* after(mounted, [], rowCount(15))

          expect(shown(pane)).toEqual(["span-15", "span-14", "span-13", "span-12"])
          expect(selected(pane)).toBe("span-15")
          expect(pane.window).toEqual({ first: 0, shown: 4, total: 15, selected: Option.some(0) })
        }),
      )

      it.live("j then k back to the top row follows the newest root again as newer roots arrive", () =>
        Effect.gen(function* () {
          yield* ingestAll(roots(3))

          const { mounted } = yield* startTracer(20, showsRows(3))

          yield* after(mounted, presses(1, "tracer.next"), (pane) => selected(pane) === "span-2")
          yield* after(mounted, presses(1, "tracer.prev"), (pane) => selected(pane) === "span-3")
          yield* ingestAll(roots(2, 4))

          const pane = yield* after(mounted, [], showsRows(5))

          expect(shown(pane)).toEqual(["span-5", "span-4", "span-3", "span-2", "span-1"])
          expect(selected(pane)).toBe("span-5")
        }),
      )

      it.live("go to newest from deep in the list shows the newest roots and follows them as more arrive", () =>
        Effect.gen(function* () {
          yield* ingestAll(roots(10))

          const { mounted } = yield* startTracer(4, rowCount(10))
          const deep = yield* after(mounted, presses(8, "tracer.next"), (pane) => selected(pane) === "span-2")

          expect(deep.window).toEqual({ first: 5, shown: 4, total: 10, selected: Option.some(8) })

          const newest = yield* after(mounted, ["tracer.newest"], (pane) => selected(pane) === "span-10")

          expect(shown(newest)).toEqual(["span-10", "span-9", "span-8", "span-7"])

          yield* ingestAll(roots(5, 11))

          const pane = yield* after(mounted, [], rowCount(15))

          expect(shown(pane)).toEqual(["span-15", "span-14", "span-13", "span-12"])
          expect(selected(pane)).toBe("span-15")
        }),
      )

      for (const opening of ["tracer.expand", "tracer.toggle"] as const) {
        it.live(`${opening} on the newest root keeps the cursor on that span while newer roots arrive above it`, () =>
          Effect.gen(function* () {
            yield* ingestAll(request)

            const { mounted } = yield* startTracer(20, showsRows(1))

            yield* after(mounted, [opening], showsRows(2))
            yield* ingestAll([Fixtures.span({ spanId: "later", name: "later" })])

            const pane = yield* after(mounted, [], showsRows(3))

            expect(shown(pane)).toEqual(["later", "request", "  db.query"])
            expect(selected(pane)).toBe("request")
          }),
        )
      }

      it.live("k back onto the expanded newest root keeps the cursor on it, and k again on the top row follows", () =>
        Effect.gen(function* () {
          yield* ingestAll(request)

          const { mounted } = yield* startTracer(20, showsRows(1))

          yield* after(mounted, ["tracer.expand"], showsRows(2))
          yield* after(mounted, presses(1, "tracer.next"), (pane) => selected(pane) === "db.query")
          yield* after(mounted, presses(1, "tracer.prev"), (pane) => selected(pane) === "request")
          yield* ingestAll([Fixtures.span({ spanId: "later", name: "later" })])

          const kept = yield* after(mounted, [], showsRows(3))

          expect(shown(kept)).toEqual(["later", "request", "  db.query"])
          expect(selected(kept)).toBe("request")

          yield* after(mounted, presses(1, "tracer.prev"), (pane) => selected(pane) === "later")
          yield* ingestAll([Fixtures.span({ spanId: "newest", name: "newest" })])

          const following = yield* after(mounted, [], showsRows(4))

          expect(selected(following)).toBe("newest")
        }),
      )

      it.live("k on the expanded newest root follows the newest root as newer roots arrive", () =>
        Effect.gen(function* () {
          yield* ingestAll(request)

          const { mounted } = yield* startTracer(20, showsRows(1))

          yield* after(mounted, ["tracer.expand", ...presses(1, "tracer.prev")], showsRows(2))
          yield* ingestAll([Fixtures.span({ spanId: "later", name: "later" })])

          const pane = yield* after(mounted, [], showsRows(3))

          expect(shown(pane)).toEqual(["later", "request", "  db.query"])
          expect(selected(pane)).toBe("later")
        }),
      )

      it.live(
        "h from a child span back to the expanded newest root keeps the cursor on it while newer roots arrive",
        () =>
          Effect.gen(function* () {
            yield* ingestAll(request)

            const { mounted } = yield* startTracer(20, showsRows(1))

            yield* after(mounted, ["tracer.expand"], showsRows(2))
            yield* after(mounted, presses(1, "tracer.next"), (pane) => selected(pane) === "db.query")
            yield* after(mounted, ["tracer.collapse"], (pane) => selected(pane) === "request")
            yield* ingestAll([Fixtures.span({ spanId: "later", name: "later" })])

            const pane = yield* after(mounted, [], showsRows(3))

            expect(shown(pane)).toEqual(["later", "request", "  db.query"])
            expect(selected(pane)).toBe("request")
          }),
      )

      it.live("expand on the selected span shows its child spans, and collapse hides them again", () =>
        Effect.gen(function* () {
          yield* ingestAll(request)

          const { mounted } = yield* startTracer(20, showsRows(1))
          const expanded = yield* after(mounted, ["tracer.expand"], showsRows(2))

          expect(shown(expanded)).toEqual(["request", "  db.query"])

          const collapsed = yield* after(mounted, ["tracer.collapse"], showsRows(1))

          expect(shown(collapsed)).toEqual(["request"])
        }),
      )

      it.live("toggle expands a collapsed row and collapses an expanded one, and does nothing on a leaf", () =>
        Effect.gen(function* () {
          yield* ingestAll(request)

          const { mounted } = yield* startTracer(20, showsRows(1))
          const opened = yield* after(mounted, ["tracer.toggle"], showsRows(2))

          const onLeaf = yield* after(
            mounted,
            [...presses(1, "tracer.next"), "tracer.toggle"],
            (pane) => pane.cursor === 1,
          )

          const closed = yield* after(mounted, [...presses(1, "tracer.prev"), "tracer.toggle"], showsRows(1))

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

          const { mounted } = yield* startTracer(20, showsRows(1))

          const onChild = yield* after(
            mounted,
            ["tracer.expand", ...presses(1, "tracer.next")],
            (pane) => pane.cursor === 1,
          )

          expect(selected(onChild)).toBe("db.query")

          const onParent = yield* after(mounted, ["tracer.collapse"], (pane) => pane.cursor === 0)

          expect(selected(onParent)).toBe("request")
          expect(onParent.window.total).toBe(2)
        }),
      )

      it.live("the cursor stays on its span while newer roots arrive above it", () =>
        Effect.gen(function* () {
          yield* ingestAll(roots(3))

          const { mounted } = yield* startTracer(20, showsRows(3))

          yield* after(mounted, presses(1, "tracer.next"), (pane) => pane.cursor === 1)
          yield* ingestAll([
            Fixtures.span({ spanId: "span-4", name: "span-4" }),
            Fixtures.span({ spanId: "span-5", name: "span-5" }),
          ])

          const pane = yield* after(mounted, [], showsRows(5))

          expect(shown(pane)).toEqual(["span-5", "span-4", "span-3", "span-2", "span-1"])
          expect(selected(pane)).toBe("span-2")
        }),
      )

      it.live(
        "moving the cursor past the last visible row scrolls the window with it, and back up past the first",
        () =>
          Effect.gen(function* () {
            yield* ingestAll(roots(10))

            const { mounted } = yield* startTracer(4, rowCount(10))
            const scrolledDown = yield* after(mounted, presses(5, "tracer.next"), (pane) => selected(pane) === "span-5")

            expect(shown(scrolledDown)).toEqual(["span-8", "span-7", "span-6", "span-5"])

            const scrolledUp = yield* after(mounted, presses(4, "tracer.prev"), (pane) => selected(pane) === "span-9")

            expect(shown(scrolledUp)).toEqual(["span-9", "span-8", "span-7", "span-6"])
          }),
      )

      it.live("shrinking the pane under a cursor on its bottom row scrolls the rows so the cursor stays visible", () =>
        Effect.gen(function* () {
          yield* ingestAll(roots(10))

          const { mounted } = yield* startTracer(4, rowCount(10))
          const onBottomRow = yield* after(mounted, presses(3, "tracer.next"), (pane) => selected(pane) === "span-7")

          expect(shown(onBottomRow)).toEqual(["span-10", "span-9", "span-8", "span-7"])

          const shrunk = yield* resizeBody(mounted, 3).pipe(Effect.andThen(after(mounted, [], showsRows(3))))

          expect(shown(shrunk)).toEqual(["span-9", "span-8", "span-7"])
          expect(selected(shrunk)).toBe("span-7")
        }),
      )

      it.live("reset also forgets expanded rows, so a span arriving again after it shows collapsed", () =>
        Effect.gen(function* () {
          yield* ingestAll(request)

          const { mounted } = yield* startTracer(20, showsRows(1))

          yield* after(mounted, ["tracer.expand"], showsRows(2))
          yield* after(mounted, ["tracer.reset"], rowCount(0))
          yield* ingestAll(request)

          const pane = yield* after(mounted, [], (current) => current.window.total > 0)

          expect(shown(pane)).toEqual(["request"])
        }),
      )

      it.live("reset empties the store and the pane, and spans arriving afterwards start a fresh tree", () =>
        Effect.gen(function* () {
          yield* ingestAll(roots(3))

          const { mounted } = yield* startTracer(20, showsRows(3))
          const store = yield* SpanStore

          yield* after(mounted, ["tracer.reset"], rowCount(0))

          const cleared = yield* store.tree

          yield* ingestAll([Fixtures.span({ spanId: "after", name: "after" })])

          const refilled = yield* after(mounted, [], showsRows(1))

          expect(cleared.roots).toEqual([])
          expect(shown(refilled)).toEqual(["after"])
        }),
      )

      it.live("the selected span offers its span ID to copy and says Effect v4 sends no location to reveal", () =>
        Effect.gen(function* () {
          yield* ingestAll(request)

          const { mounted } = yield* startTracer(20, showsRows(1))

          expect(selectionOf(mounted)).toEqual(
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

          yield* startTracer(20, showsRows(2))
          const selection = yield* CommandRequests.CommandRequests

          yield* TestComponent.press("tracer.next", "selection.copy", "selection.reveal")

          const maybeSpan1 = Option.some({
            copy: Option.some({ name: "the span ID of span-1", text: "span-1" }),
            location: Result.fail("span-1 has no usable source location in its reported attributes"),
          })

          expect([yield* selection.next, yield* selection.next]).toEqual([
            CommandRequests.CommandRequest.cases.Copy.make({ selected: maybeSpan1 }),
            CommandRequests.CommandRequest.cases.Reveal.make({ selected: maybeSpan1 }),
          ])
        }),
      )

      it.live(
        "the details cursor walks every line, and the ids, attributes and events each copy their whole value",
        () =>
          Effect.gen(function* () {
            yield* ingestAll([
              Fixtures.span({ spanId: "root", name: "request", attributes: `[["http.query","a\\nb"]]` }),
              Fixtures.spanEvent("root", "request received", "1500"),
            ])

            const { mounted } = yield* startTracer(20, showsRows(1))
            const copies = []

            for (const _ of Array.range(1, 16)) {
              const maybeCopy = yield* detailsCopy(mounted)

              copies.push(maybeCopy)
              yield* after(mounted, ["details.down"], () => true)
            }

            const maybeLastCopy = yield* detailsCopy(mounted)

            copies.push(maybeLastCopy)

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

          const { mounted } = yield* startTracer(20, showsRows(2))

          const moved = yield* after(mounted, ["details.down"], (pane) => Option.contains(pane.detailsCursor, 1))

          const otherSpan = yield* after(mounted, presses(1, "tracer.next"), (pane) => selected(pane) === "span-1")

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
            Fixtures.span({
              spanId: "located",
              name: "located",
              attributes: `[["@effect/devtools/trace","main (/srv/app/src/main.ts:12:3)"]]`,
            }),
          ])

          const { mounted } = yield* startTracer(20, showsRows(1))

          expect(Option.map(selectionOf(mounted), (row) => row.location)).toEqual(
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
              Fixtures.span({ spanId: "vague", name: "vague", attributes: `[["@effect/devtools/trace","${trace}"]]` }),
            ])

            const { mounted } = yield* startTracer(20, showsRows(1))

            expect(Option.map(selectionOf(mounted), (row) => row.location)).toEqual(
              Option.some(Result.fail("vague has no usable source location in its reported attributes")),
            )
          }),
        )
      }

      it.live("the selected span is reported inside the key press, and only when it changes", () =>
        Effect.gen(function* () {
          yield* ingestAll(roots(2))

          const { mounted } = yield* startTracer(20, showsRows(2))

          yield* TestComponent.press("tracer.next", "tracer.next", "details.down", "tracer.prev")

          expect(mounted.emitted).toEqual([
            TracerPane.TracerEvents.SelectedSpan({ spanId: Option.some("span-2") }),
            TracerPane.TracerEvents.SelectedSpan({ spanId: Option.some("span-1") }),
            TracerPane.TracerEvents.SelectedSpan({ spanId: Option.some("span-2") }),
          ])
        }),
      )

      it.live("an empty tracer has nothing selected", () =>
        Effect.gen(function* () {
          const { mounted } = yield* startTracer(20, showsRows(0))

          expect(selectionOf(mounted)).toEqual(Option.none())
        }),
      )

      it.effect("while shown, a visible running span's time ticks with the clock, and once hidden it stops", () =>
        Effect.gen(function* () {
          yield* ingestAll([Fixtures.span({ spanId: "busy", name: "busy", status: Fixtures.startedAt("0") })])

          const mounted = yield* mountPane

          yield* resizeBody(mounted, 5)
          yield* TestClock.adjust("150 millis")
          yield* TestComponent.reach(mounted, (model) => tracerPane(model).window.total === 1)
          yield* TestClock.adjust("2 seconds")

          const ticking = yield* TestComponent.reach(mounted, (model) => model.now >= 2_000_000_000n)

          const maybeRunningFor = Option.map(Array.head(tracerPane(ticking).rows), (row) =>
            durationText(row.status, ticking.now),
          )

          mounted.setProps({ focus: "main", active: false })
          yield* TestComponent.reach(mounted, () => true)

          const hidden = TestComponent.modelOf(mounted)

          yield* TestClock.adjust("2 seconds")

          expect([
            Option.map(maybeRunningFor, (text) => text.endsWith("s+")),
            TestComponent.modelOf(mounted).now,
          ]).toEqual([Option.some(true), hidden.now])
        }),
      )
    })

    const scrolledLines = 8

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
        apply: (mounted: MountedPane) => whileHidden(mounted, newerRoot(mounted)),
        selects: "span-3",
        cursorLine: 0,
      },
      {
        change: "a newer root arrives above the selected span while the pane is hidden",
        subject: "stays",
        pin: true,
        apply: (mounted: MountedPane) => whileHidden(mounted, newerRoot(mounted)),
        selects: "span-1",
        cursorLine: 11,
      },
    ]

    describe("tracer pane details", () => {
      for (const { change, subject, pin, apply, selects, cursorLine } of scrollCases) {
        it.live(`the details cursor ${subject === "changes" ? "starts over" : "stays put"} when ${change}`, () =>
          Effect.gen(function* () {
            yield* ingestAll(roots(2))

            const { mounted } = yield* startTracer(8, showsRows(2))

            if (pin) {
              yield* pinned(mounted)
            }

            const scrolled = yield* after(
              mounted,
              presses(scrolledLines, "details.down"),
              () => TestComponent.modelOf(mounted).details.line === scrolledLines,
            )

            yield* apply(mounted)

            const pane = tracerPane(TestComponent.modelOf(mounted))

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
