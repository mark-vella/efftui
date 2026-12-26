import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as HashSet from "effect/HashSet"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Result from "effect/Result"
import * as TestClock from "effect/testing/TestClock"
import * as TestHost from "effect/ui/testing/TestHost"

import type { Viewport } from "@efftui/app/scroll.ts"
import * as CommandRequests from "@efftui/commands/CommandRequests.ts"
import type { CommandId } from "@efftui/keymap/keybind.ts"
import * as TestComponent from "@efftui/testing/component.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { spanStores } from "@efftui/testing/remote-session.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { TraceScope } from "@efftui/tracer/TraceScope.ts"
import * as Fixtures from "@efftui/tracer/fixtures.ts"
import * as Details from "@efftui/ui/details.ts"
import { overflowHint } from "@efftui/ui/overflow.ts"

import * as TimelineLayout from "./TimelineLayout.ts"
import * as WaterfallPane from "./WaterfallPane.ts"
import { paneRow, timelinePane } from "./pane.ts"
import * as State from "./state.ts"

const nanosPerMilli = 1_000_000

const at = (millis: number) => `${BigInt(Math.round(millis * 1000)) * 1000n}`

const millisOf = (nanos: bigint) => Number(nanos) / nanosPerMilli

const requestJson = Fixtures.spanJson({
  spanId: "request",
  name: "request",
  status: Fixtures.succeededBetween(at(0), at(8)),
})

const underRequest = Fixtures.someParent(requestJson)

const request = [
  Fixtures.span({ spanId: "request", name: "request", status: Fixtures.succeededBetween(at(0), at(8)) }),
  Fixtures.span({
    spanId: "auth",
    name: "auth",
    status: Fixtures.succeededBetween(at(1), at(2)),
    parent: underRequest,
  }),
  Fixtures.span({
    spanId: "query",
    name: "db.query",
    status: Fixtures.failedBetween(at(2), at(6), "timeout"),
    parent: underRequest,
  }),
  Fixtures.span({
    spanId: "render",
    name: "render",
    status: Fixtures.succeededBetween(at(6), at(8)),
    parent: underRequest,
  }),
]

const poll = Fixtures.span({ spanId: "poll", name: "poll", status: Fixtures.startedAt(at(10)) })

const laterRoots = Array.makeBy(SpanTree.maxRetainedRoots, (index) =>
  Fixtures.span({ spanId: `later-${index}`, name: "later", status: Fixtures.succeededBetween(at(20), at(30)) }),
)

const ingestAll = (messages: ReadonlyArray<SpanTree.Telemetry>) =>
  SpanStore.use((store) =>
    Effect.forEach(messages, (message) => store.ingest(Fixtures.reported(message)), { concurrency: 1, discard: true }),
  )

const windowOf = (state: State.TimelineState) =>
  Option.map(state.framing, (framing) => [millisOf(framing.window.start), millisOf(framing.window.end)])

const boundsOf = (state: State.TimelineState) =>
  Option.map(state.framing, (framing) => [millisOf(framing.bounds.start), millisOf(framing.bounds.end)])

const rowsOf = (state: State.TimelineState) =>
  Option.match(timelinePane(state).rows, {
    onNone: () => [],
    onSome: ({ entries, selected: maybeSpanId, scale }) =>
      Array.map(entries, (entry) => ({
        ...paneRow(entry, scale),
        isSelected: Option.contains(maybeSpanId, entry.node.spanId),
      })),
  })

const rowTexts = (state: State.TimelineState) =>
  Array.map(rowsOf(state), (row) => `${row.isSelected ? ">" : " "}${row.name}`)

const headerOf = (state: State.TimelineState): string => timelinePane(state).summary.full

const lineText = Details.DetailLine.$match({
  Title: (line) => line.text,
  Heading: (line) => `# ${line.text}`,
  Text: (line) => line.text,
  Fact: (line) => `${line.label}: ${line.value}`,
  Hint: (line) => line.text,
  Blank: () => "",
})

const infoLines = (state: State.TimelineState) =>
  Function.pipe(
    timelinePane(state).details.full,
    Array.map(lineText),
    Array.filter((line) => line !== ""),
  )

const shownDetails = (state: State.TimelineState) => {
  const view = timelinePane(state)

  return Function.pipe(view.details.full, Array.drop(view.detailsTop), Array.map(lineText))
}

const startPane = Effect.fnUntraced(function* (props: { readonly active: boolean }) {
  const initial: typeof WaterfallPane.WaterfallPane.props.Type = {
    focus: "main",
    active: props.active,
    treeSpan: Option.none(),
  }

  const given = yield* Ref.make(initial)
  const mounted = yield* TestHost.mount(WaterfallPane.WaterfallPane, initial)

  return {
    mounted,
    change: (changed: Partial<typeof initial>) =>
      Ref.updateAndGet(given, (current) => ({ ...current, ...changed })).pipe(
        Effect.map((next) => mounted.setProps(next)),
      ),
  }
})

type StartedPane = Effect.Success<ReturnType<typeof startPane>>

const after = (
  pane: StartedPane,
  commands: ReadonlyArray<CommandId>,
  settled: (state: State.TimelineState) => boolean,
) => TestComponent.press(...commands).pipe(Effect.andThen(TestComponent.reach(pane.mounted, settled)))

const show = (pane: StartedPane, settled: (state: State.TimelineState) => boolean) =>
  pane.change({ active: true }).pipe(Effect.andThen(TestComponent.reach(pane.mounted, settled)))

const hide = (pane: StartedPane) =>
  pane.change({ active: false }).pipe(Effect.andThen(TestComponent.reach(pane.mounted, () => true)))

const treeSelects = (pane: StartedPane, spanId: string) => pane.change({ treeSpan: Option.some(spanId) })

const resize = (pane: StartedPane, body: Viewport, settled: (state: State.TimelineState) => boolean) =>
  Effect.sync(() => pane.mounted.send(WaterfallPane.WaterfallMessage.ResizedBody({ body }))).pipe(
    Effect.andThen(TestComponent.reach(pane.mounted, (state) => state.body.rows === body.rows && settled(state))),
  )

const presses = (count: number, command: CommandId) => Array.makeBy(count, () => command)

const isFramed = (state: State.TimelineState) => Option.isSome(state.framing)

const showsAllTraces = (state: State.TimelineState) => TraceScope.guards.AllTraces(state.scope)

const scopedTo = (rootId: string) => (state: State.TimelineState) =>
  TraceScope.guards.Trace(state.scope) && state.scope.rootId === rootId

const selected = (spanId: string) => (state: State.TimelineState) =>
  Option.exists(state.selection, (selection) => selection.spanId === spanId)

const windowIs = (start: number, end: number) => (state: State.TimelineState) =>
  Option.exists(windowOf(state), ([shownStart, shownEnd]) => shownStart === start && shownEnd === end)

const startTimeline = Effect.fnUntraced(function* (
  messages: ReadonlyArray<SpanTree.Telemetry> = [...request, poll],
  rows = 20,
) {
  yield* TestClock.adjust("12 millis")
  yield* ingestAll(messages)

  const pane = yield* startPane({ active: true })

  yield* resize(pane, { columns: 57, rows }, isFramed)

  const state = yield* after(pane, ["timeline.scope"], (current) => isFramed(current) && showsAllTraces(current))

  return { pane, state }
})

const finalFrame = (state: State.TimelineState) =>
  isFramed(state) &&
  selected("request")(state) &&
  Option.exists(SpanTree.find(state.tree, "request"), (node) => node.children.length === 3)

const timingOf = (state: State.TimelineState) => Array.filter(infoLines(state), (line) => /^(start|end):/.test(line))

const underCursor = (state: State.TimelineState) =>
  Option.flatMap(timelinePane(state).detailsCursor, (line) =>
    Array.get(Array.map(timelinePane(state).details.full, lineText), line),
  )

const facts = (state: State.TimelineState) => Array.map(rowsOf(state), (row) => `${row.duration} ${row.outcome}`)

for (const { where, layer } of spanStores) {
  describe(where, () => {
    const it = testEffect(
      Layer.mergeAll(layer, CommandRequests.commandRequestsLayer).pipe(Layer.provideMerge(TestComponent.componentHost)),
    )

    describe("waterfall pane", () => {
      it.effect(
        "the store's traces are framed from the earliest start to now while a span runs, following, with the newest root selected",
        () =>
          Effect.gen(function* () {
            const { state } = yield* startTimeline()

            expect(windowOf(state)).toEqual(Option.some([0, 12]))
            expect(headerOf(state)).toBe("2 traces · 5 spans · 0–12.0ms · following")
            expect(rowTexts(state)).toEqual([" ▸ request", ">· poll"])
            expect(Array.take(infoLines(state), 2)).toEqual(["poll", "RUNNING · 2.00ms+"])
          }),
      )

      it.effect("k selects the oldest trace's root, whose info shows its timing, ids and missing location", () =>
        Effect.gen(function* () {
          const { pane } = yield* startTimeline()
          const state = yield* after(pane, ["timeline.prev"], selected("request"))

          expect(rowTexts(state)).toEqual([">▸ request", " · poll"])
          expect(infoLines(state)).toEqual([
            "request",
            "OK · 8.00ms",
            "# Outcome",
            "succeeded",
            "# Timing",
            "start: +0ns from first span",
            "end: +8.00ms from first span",
            "# Compared with the same name",
            "1 ended, all retained traces",
            "p50: = max 8.00ms (n < 2)",
            "p95: = max 8.00ms (n < 20)",
            "p99: = max 8.00ms (n < 100)",
            "this span 8.00ms",
            "the only ended request",
            "# Identity",
            "location: not sent",
            "trace: trace-1",
            "span: request",
            "parent: none, a root span",
          ])
        }),
      )

      it.effect("moving the cursor keeps the values every row is drawn from, so the view reuses the rows", () =>
        Effect.gen(function* () {
          const { pane, state } = yield* startTimeline()
          const moved = yield* after(pane, ["timeline.prev"], selected("request"))
          const before = Option.getOrThrow(timelinePane(state).rows)
          const now = Option.getOrThrow(timelinePane(moved).rows)

          expect(now.scale.framing).toBe(before.scale.framing)
          expect(now.scale.columns).toBe(before.scale.columns)
          expect(now.scale.now).toBe(before.scale.now)
          expect(now.entries).toHaveLength(2)
          expect(Array.every(now.entries, (entry, index) => entry === before.entries[index])).toBe(true)
        }),
      )

      it.effect("a failed span's info lists its error after its timing", () =>
        Effect.gen(function* () {
          const { pane } = yield* startTimeline()

          const state = yield* after(
            pane,
            ["timeline.prev", "timeline.expand", ...presses(2, "timeline.next")],
            selected("query"),
          )

          expect(Array.take(infoLines(state), 7)).toEqual([
            "db.query",
            "FAILED · 4.00ms · Error",
            "# Outcome",
            "Error: timeout",
            "# Timing",
            "start: +2.00ms from first span",
            "end: +6.00ms from first span",
          ])
        }),
      )

      it.effect(
        "l expands the selected span, h collapses it, and h on a child without children selects its parent even after l",
        () =>
          Effect.gen(function* () {
            const { pane } = yield* startTimeline()

            const expanded = yield* after(
              pane,
              ["timeline.prev", "timeline.expand"],
              (state) => rowTexts(state).length === 5,
            )

            const onChild = yield* after(pane, presses(2, "timeline.next"), selected("query"))
            const onParent = yield* after(pane, ["timeline.expand", "timeline.collapse"], selected("request"))
            const collapsed = yield* after(pane, ["timeline.collapse"], (state) => rowTexts(state).length === 2)

            expect(rowTexts(expanded)).toEqual([">▾ request", "   · auth", "   · db.query", "   · render", " · poll"])
            expect(rowTexts(onChild)).toEqual([" ▾ request", "   · auth", ">  · db.query", "   · render", " · poll"])
            expect(rowTexts(onParent)).toEqual([">▾ request", "   · auth", "   · db.query", "   · render", " · poll"])
            expect(rowTexts(collapsed)).toEqual([">▸ request", " · poll"])
          }),
      )

      it.effect("g selects the newest trace's root", () =>
        Effect.gen(function* () {
          const { pane } = yield* startTimeline()

          yield* after(pane, ["timeline.prev"], selected("request"))

          const state = yield* after(pane, ["timeline.newest"], selected("poll"))

          expect(rowTexts(state)).toEqual([" ▸ request", ">· poll"])
        }),
      )

      it.effect(
        "zooming in keeps the selected span's start in place and stops following; zooming out stops at the whole trace",
        () =>
          Effect.gen(function* () {
            const { pane } = yield* startTimeline()

            yield* after(pane, ["timeline.prev", "timeline.expand", "timeline.next"], selected("auth"))

            const zoomedIn = yield* after(pane, ["timeline.zoom-in"], windowIs(0.5, 6.5))
            const zoomedOut = yield* after(pane, ["timeline.zoom-out"], windowIs(0, 12))
            const atMost = yield* after(pane, ["timeline.zoom-out", "timeline.prev"], selected("request"))

            expect([windowOf(zoomedIn), zoomedIn.following]).toEqual([Option.some([0.5, 6.5]), false])
            expect(windowOf(zoomedOut)).toEqual(Option.some([0, 12]))
            expect(windowOf(atMost)).toEqual(Option.some([0, 12]))
            expect(headerOf(atMost)).toBe("2 traces · 5 spans · 0–12.0ms · not following")
          }),
      )

      it.effect(
        "with an external span selected, zoom centres on the window, pan moves a quarter of it, and both stop at the bounds",
        () =>
          Effect.gen(function* () {
            const { pane, state } = yield* startTimeline([
              ...request,
              Fixtures.span({
                spanId: "local",
                name: "local",
                status: Fixtures.succeededBetween(at(9), at(12)),
                parent: Fixtures.someParent(Fixtures.externalSpanJson("remote")),
              }),
            ])

            expect(Option.map(state.selection, (selection) => selection.spanId)).toEqual(Option.some("remote"))

            const zoomed = yield* after(pane, ["timeline.zoom-in"], windowIs(3, 9))
            const later = yield* after(pane, ["timeline.pan-later"], windowIs(4.5, 10.5))
            const atEnd = yield* after(pane, presses(3, "timeline.pan-later"), windowIs(6, 12))
            const atStart = yield* after(pane, presses(5, "timeline.pan-earlier"), windowIs(0, 6))

            expect([windowOf(zoomed), windowOf(later), windowOf(atEnd), windowOf(atStart)]).toEqual([
              Option.some([3, 9]),
              Option.some([4.5, 10.5]),
              Option.some([6, 12]),
              Option.some([0, 6]),
            ])
          }),
      )

      it.effect("fit shows the whole scope again after a zoom and follows it as the running span grows", () =>
        Effect.gen(function* () {
          const { pane } = yield* startTimeline()

          yield* after(pane, presses(2, "timeline.zoom-in"), windowIs(7.5, 10.5))

          const fitted = yield* after(pane, ["timeline.fit"], windowIs(0, 12))

          yield* TestClock.adjust("100 millis")

          const grown = yield* after(pane, [], (state) => millisOf(state.now) === 112)

          expect([windowOf(fitted), headerOf(fitted)]).toEqual([
            Option.some([0, 12]),
            "2 traces · 5 spans · 0–12.0ms · following",
          ])
          expect(windowOf(grown)).toEqual(Option.some([0, 112]))
        }),
      )

      it.effect("while following, a fitted window grows with a running span at every tick", () =>
        Effect.gen(function* () {
          const { pane } = yield* startTimeline()

          yield* TestClock.adjust("100 millis")

          const grown = yield* after(pane, [], windowIs(0, 112))

          expect([boundsOf(grown), windowOf(grown), millisOf(grown.now)]).toEqual([
            Option.some([0, 112]),
            Option.some([0, 112]),
            112,
          ])
        }),
      )

      it.effect(
        "f follows again: a zoomed window jumps to the newest time and then slides along as the span runs",
        () =>
          Effect.gen(function* () {
            const { pane } = yield* startTimeline()

            yield* after(pane, ["timeline.zoom-in"], windowIs(5, 11))

            const following = yield* after(pane, ["timeline.follow"], windowIs(6, 12))

            yield* TestClock.adjust("100 millis")

            const slid = yield* after(pane, [], windowIs(106, 112))

            expect([windowOf(following), following.following]).toEqual([Option.some([6, 12]), true])
            expect(windowOf(slid)).toEqual(Option.some([106, 112]))
          }),
      )

      it.effect("when not following, the window holds still while the running span stretches the bounds", () =>
        Effect.gen(function* () {
          const { pane } = yield* startTimeline()

          yield* after(pane, ["timeline.zoom-in"], windowIs(5, 11))
          yield* TestClock.adjust("100 millis")

          const held = yield* after(pane, [], (state) => millisOf(state.now) === 112)

          expect([boundsOf(held), windowOf(held)]).toEqual([Option.some([0, 112]), Option.some([5, 11])])
        }),
      )

      it.effect("with no span running the clock is not read again, so now stays at the last tree change", () =>
        Effect.gen(function* () {
          const { pane } = yield* startTimeline(request)

          yield* TestClock.adjust("1 second")

          const state = yield* after(pane, ["timeline.fit"], isFramed)

          expect([millisOf(state.now), windowOf(state)]).toEqual([12, Option.some([0, 8])])
        }),
      )

      it.effect("the clock stops when the last running span ends, so now stays at that tree change", () =>
        Effect.gen(function* () {
          const { pane } = yield* startTimeline()

          yield* ingestAll([
            Fixtures.span({ spanId: "poll", name: "poll", status: Fixtures.succeededBetween(at(10), at(12)) }),
          ])
          yield* TestClock.adjust("100 millis")
          yield* after(pane, [], (state) => !TimelineLayout.isRunning(state.tree, state.scope))
          yield* TestClock.adjust("1 second")

          const state = yield* after(pane, ["timeline.fit"], isFramed)

          expect([millisOf(state.now), boundsOf(state), windowOf(state)]).toEqual([
            112,
            Option.some([0, 12]),
            Option.some([0, 12]),
          ])
        }),
      )

      it.effect(
        "while hidden a tree change frames nothing and no clock is read; showing the pane frames the newest trace at now and selects its root",
        () =>
          Effect.gen(function* () {
            yield* TestClock.adjust("12 millis")
            yield* ingestAll([...request, poll])

            const pane = yield* startPane({ active: false })

            const hidden = yield* resize(pane, { columns: 57, rows: 20 }, (state) => state.tree.roots.length === 2)

            yield* TestClock.adjust("1 second")

            const later = yield* resize(pane, { columns: 57, rows: 21 }, () => true)
            const shown = yield* show(pane, windowIs(10, 1012))

            expect([hidden.framing, millisOf(later.now), timelinePane(later).storeIsEmpty]).toEqual([
              Option.none(),
              12,
              false,
            ])
            expect([timelinePane(shown).title, headerOf(shown), rowTexts(shown)]).toEqual([
              "Waterfall · poll · trace-1",
              "trace 1 of 2 · 1 span · 0–1.00s · following",
              [">· poll"],
            ])
          }),
      )

      it.effect("hiding the pane stops the clock until it shows again", () =>
        Effect.gen(function* () {
          const { pane } = yield* startTimeline()

          yield* hide(pane)
          yield* TestClock.adjust("1 second")

          const hidden = yield* resize(pane, { columns: 57, rows: 22 }, () => true)
          const shown = yield* show(pane, windowIs(0, 1012))

          expect([millisOf(hidden.now), windowOf(hidden)]).toEqual([12, Option.some([0, 12])])
          expect(windowOf(shown)).toEqual(Option.some([0, 1012]))
        }),
      )

      it.effect("t narrows to the selected span's trace, fitted to it, and t again shows every trace", () =>
        Effect.gen(function* () {
          const { pane } = yield* startTimeline()

          yield* after(pane, ["timeline.prev", ...presses(3, "timeline.zoom-in")], windowIs(0, 1.5))

          const narrowed = yield* after(pane, ["timeline.scope"], scopedTo("request"))

          const widened = yield* after(pane, ["timeline.scope"], showsAllTraces)

          expect([headerOf(narrowed), windowOf(narrowed), rowTexts(narrowed)]).toEqual([
            "trace 2 of 2 · 4 spans · 0–8.00ms · following",
            Option.some([0, 8]),
            [">▸ request"],
          ])
          expect([windowOf(widened), rowTexts(widened)]).toEqual([Option.some([0, 12]), [">▸ request", " · poll"]])
        }),
      )

      it.effect("t after a zoom fits and follows, so the fitted window grows with the running span at every tick", () =>
        Effect.gen(function* () {
          const { pane } = yield* startTimeline()

          yield* after(pane, ["timeline.zoom-in"], windowIs(5, 11))

          const widened = yield* after(pane, presses(2, "timeline.scope"), windowIs(0, 12))

          yield* TestClock.adjust("100 millis")

          const grown = yield* after(pane, [], (state) => millisOf(state.now) === 112)

          expect(headerOf(widened)).toBe("2 traces · 5 spans · 0–12.0ms · following")
          expect(windowOf(grown)).toEqual(Option.some([0, 112]))
        }),
      )

      it.effect(
        "emptying the store clears the selection, the scope and the frame, and spans arriving afterwards start afresh on their root",
        () =>
          Effect.gen(function* () {
            const { pane } = yield* startTimeline()
            const store = yield* SpanStore

            yield* after(pane, ["timeline.newest", "timeline.scope"], windowIs(10, 12))
            yield* store.reset
            yield* TestClock.adjust("100 millis")

            const emptied = yield* after(pane, [], (state) => !isFramed(state))

            yield* ingestAll(request)
            yield* TestClock.adjust("100 millis")

            const refilled = yield* after(pane, [], isFramed)

            expect([headerOf(emptied), Option.isNone(emptied.selection)]).toEqual([
              "0 traces · 0 spans · following",
              true,
            ])
            expect([headerOf(refilled), windowOf(refilled), rowTexts(refilled)]).toEqual([
              "trace 1 of 1 · 4 spans · 0–8.00ms · following",
              Option.some([0, 8]),
              [">▸ request"],
            ])
          }),
      )

      it.effect("selecting past the last visible row scrolls the rows with the selection", () =>
        Effect.gen(function* () {
          const { pane } = yield* startTimeline([...request, poll], 15)

          yield* after(pane, ["timeline.prev", "timeline.expand"], (state) => HashSet.size(state.expanded) === 1)

          const scrolled = yield* after(pane, presses(4, "timeline.next"), selected("poll"))

          expect(rowTexts(scrolled)).toEqual(["   · db.query", "   · render", ">· poll"])
        }),
      )

      it.effect(
        "the selected span copies its span ID and reveals the place its trace attribute names, or says it has none",
        () =>
          Effect.gen(function* () {
            const located = Fixtures.span({
              spanId: "located",
              name: "located",
              status: Fixtures.succeededBetween(at(9), at(11)),
              attributes: `[["@effect/devtools/trace","located (/app/src/db.ts:12:5)"]]`,
            })

            const { pane } = yield* startTimeline([...request, located])

            const missing = yield* after(pane, ["timeline.prev"], selected("request"))
            const found = yield* after(pane, ["timeline.next"], selected("located"))

            expect([State.timelineSelected(missing), State.timelineSelected(found)]).toEqual([
              Option.some({
                copy: Option.some({ name: "the span ID of request", text: "request" }),
                location: Result.fail("request has no usable source location in its reported attributes"),
              }),
              Option.some({
                copy: Option.some({ name: "the span ID of located", text: "located" }),
                location: Result.succeed({ path: "/app/src/db.ts", line: 12, column: 5 }),
              }),
            ])
            expect(Array.drop(infoLines(found), 15)).toEqual([
              "location: /app/src/db.ts:12:5",
              "trace: trace-1",
              "span: located",
              "parent: none, a root span",
            ])
          }),
      )

      it.effect("j on an empty pane chooses nothing, so the first spans to arrive still select their root", () =>
        Effect.gen(function* () {
          const pane = yield* startPane({ active: true })

          yield* resize(pane, { columns: 57, rows: 20 }, () => true)
          yield* after(pane, ["timeline.next"], () => true)
          yield* ingestAll(request)

          yield* TestClock.adjust("100 millis").pipe(
            Effect.repeat({ until: () => finalFrame(TestComponent.modelOf(pane.mounted)) }),
          )
          const state = yield* after(pane, [], finalFrame)

          expect(rowTexts(state)).toEqual([">▸ request"])
        }),
      )

      it.effect("with no spans nothing is selected, so there is nothing to copy or reveal", () =>
        Effect.gen(function* () {
          const pane = yield* startPane({ active: true })
          const state = yield* resize(pane, { columns: 57, rows: 20 }, () => true)

          expect([State.timelineSelected(state), infoLines(state)]).toEqual([Option.none(), ["No span selected."]])
        }),
      )

      it.effect(
        "copy and reveal sent right after a selection move request the span the selection moved to, in order",
        () =>
          Effect.gen(function* () {
            const requests = yield* CommandRequests.CommandRequests

            yield* startTimeline()

            yield* TestComponent.press("timeline.prev", "timeline.next", "selection.copy", "selection.reveal")

            const maybeSelectedPoll = Option.some({
              copy: Option.some({ name: "the span ID of poll", text: "poll" }),
              location: Result.fail("poll has no usable source location in its reported attributes"),
            })

            const made = yield* Effect.replicateEffect(requests.next, 2)

            expect(made).toEqual([
              CommandRequests.CommandRequest.cases.Copy.make({ selected: maybeSelectedPoll }),
              CommandRequests.CommandRequest.cases.Reveal.make({ selected: maybeSelectedPoll }),
            ])
          }),
      )

      it.effect("the trace it shows is reported inside the key press, and only when it changes", () =>
        Effect.gen(function* () {
          const { pane } = yield* startTimeline()

          const alreadyReported = pane.mounted.emitted.length

          yield* TestComponent.press(
            "timeline.prev",
            "timeline.zoom-in",
            "timeline.expand",
            "timeline.next",
            "details.down",
          )
          yield* TestComponent.press("timeline.newest")

          expect(Array.drop(pane.mounted.emitted, alreadyReported)).toEqual([
            WaterfallPane.WaterfallEvents.SelectedTrace({ rootId: Option.some("request") }),
            WaterfallPane.WaterfallEvents.SelectedTrace({ rootId: Option.some("poll") }),
          ])
        }),
      )

      it.effect("the selection stays on its span when a new child appears above it", () =>
        Effect.gen(function* () {
          const { pane } = yield* startTimeline()

          yield* after(
            pane,
            ["timeline.prev", "timeline.expand", "timeline.newest"],
            (state) => selected("poll")(state) && rowTexts(state).length === 5,
          )
          yield* ingestAll([
            Fixtures.span({
              spanId: "audit",
              name: "audit",
              status: Fixtures.succeededBetween(at(8), at(9)),
              parent: underRequest,
            }),
          ])
          yield* TestClock.adjust("100 millis")

          const state = yield* after(pane, [], (current) => rowTexts(current).length === 6)

          expect(rowTexts(state)).toEqual([
            " ▾ request",
            "   · auth",
            "   · db.query",
            "   · render",
            "   · audit",
            ">· poll",
          ])
        }),
      )

      it.effect("a trace scope whose root stops being a root falls back to every trace", () =>
        Effect.gen(function* () {
          const { pane } = yield* startTimeline()

          yield* after(pane, ["timeline.newest", "timeline.scope"], scopedTo("poll"))
          yield* ingestAll([
            Fixtures.span({ spanId: "poll", name: "poll", status: Fixtures.startedAt(at(10)), parent: underRequest }),
          ])
          yield* TestClock.adjust("100 millis")

          const state = yield* after(pane, [], (current) => current.tree.roots.length === 1)

          expect([headerOf(state), rowTexts(state)]).toEqual([
            "1 trace · 5 spans · 0–112ms · following",
            [">▸ request"],
          ])
        }),
      )

      it.effect("a span name holding a terminal escape and a line break shows them as spaces in its row", () =>
        Effect.gen(function* () {
          const { state } = yield* startTimeline([
            Fixtures.span({
              spanId: "evil",
              name: String.raw`evil\u001b[41mRED\nname`,
              status: Fixtures.succeededBetween(at(1), at(2)),
            }),
          ])

          expect(rowTexts(state)).toEqual([">· evil [41mRED name"])
        }),
      )

      it.effect("a shorter pane scrolls the rows so the selected span stays in view", () =>
        Effect.gen(function* () {
          const { pane } = yield* startTimeline()

          yield* after(
            pane,
            ["timeline.prev", "timeline.expand", "timeline.newest"],
            (state) => selected("poll")(state) && rowTexts(state).length === 5,
          )

          const state = yield* resize(pane, { columns: 57, rows: 14 }, () => true)

          expect(rowTexts(state)).toEqual(["   · db.query", "   · render", ">· poll"])
        }),
      )

      it.effect("spans arriving after the store empties count their offsets from the new earliest start", () =>
        Effect.gen(function* () {
          const { pane } = yield* startTimeline()
          const store = yield* SpanStore

          yield* store.reset
          yield* TestClock.adjust("100 millis")
          yield* after(pane, [], (state) => !isFramed(state))
          yield* ingestAll([
            Fixtures.span({ spanId: "late", name: "late", status: Fixtures.succeededBetween(at(20), at(25)) }),
          ])
          yield* TestClock.adjust("100 millis")

          const state = yield* after(pane, ["timeline.next"], selected("late"))

          expect(Function.pipe(infoLines(state), Array.take(7), Array.drop(4))).toEqual([
            "# Timing",
            "start: +0ns from trace root",
            "end: +5.00ms from trace root",
          ])
          expect(Option.some(timelinePane(state).ruler.trimStart().slice(0, 4))).toEqual(Option.some("▏0ms"))
        }),
      )

      for (const { name, messages, root, child, timing } of [
        {
          name: "a child that starts before its root counts back from the root's start",
          messages: [
            Fixtures.span({ spanId: "late", name: "late", status: Fixtures.succeededBetween(at(10), at(20)) }),
            Fixtures.span({
              spanId: "early",
              name: "early",
              status: Fixtures.succeededBetween(at(5), at(15)),
              parent: Fixtures.someParent(
                Fixtures.spanJson({ spanId: "late", name: "late", status: Fixtures.succeededBetween(at(10), at(20)) }),
              ),
            }),
          ],
          root: "late",
          child: "early",
          timing: {
            summary: "trace 1 of 1 · 2 spans · -5.00ms–10.0ms · following",
            ruler: "▏-5ms  ▏0ms   ▏5ms",
            root: ["start: +0ns from trace root", "end: +10.00ms from trace root"],
            child: ["start: -5.00ms from trace root", "end: +5.00ms from trace root"],
          },
        },
        {
          name: "a trace under an external root counts from its first timed span and says so",
          messages: [
            Fixtures.span({
              spanId: "local",
              name: "local",
              status: Fixtures.succeededBetween(at(10), at(15)),
              parent: Fixtures.someParent(Fixtures.externalSpanJson("remote")),
            }),
            Fixtures.span({
              spanId: "after",
              name: "after",
              status: Fixtures.succeededBetween(at(12), at(20)),
              parent: Fixtures.someParent(Fixtures.externalSpanJson("remote")),
            }),
          ],
          root: "remote",
          child: "local",
          timing: {
            summary: "trace 1 of 1 · 2 spans · 0–10.0ms · following",
            ruler: "▏0ms       ▏5ms",
            root: [],
            child: ["start: +0ns from first timed span", "end: +5.00ms from first timed span"],
          },
        },
      ]) {
        it.effect(`${name}, in the timing, the summary and the ruler`, () =>
          Effect.gen(function* () {
            yield* TestClock.adjust("30 millis")
            yield* ingestAll(messages)

            const pane = yield* startPane({ active: true })

            yield* resize(pane, { columns: 100, rows: 20 }, isFramed)

            const onRoot = yield* after(pane, ["timeline.next"], selected(root))

            const onChild = yield* after(pane, ["timeline.expand", "timeline.next"], selected(child))

            expect({
              summary: headerOf(onRoot),
              ruler: timelinePane(onRoot).ruler.trimEnd(),
              root: timingOf(onRoot),
              child: timingOf(onChild),
            }).toEqual(timing)
          }),
        )
      }

      for (const { visibility, active } of [
        { visibility: "shown", active: true },
        { visibility: "hidden", active: false },
      ]) {
        it.effect(
          `a reset followed by a span within one tree interval starts afresh and following while the pane is ${visibility}`,
          () =>
            Effect.gen(function* () {
              const { pane } = yield* startTimeline()
              const store = yield* SpanStore

              yield* after(
                pane,
                ["timeline.newest", "timeline.scope", "timeline.zoom-in"],
                (state) => scopedTo("poll")(state) && !state.following,
              )
              yield* pane.change({ active })
              yield* store.reset
              yield* ingestAll([
                Fixtures.span({ spanId: "late", name: "late", status: Fixtures.succeededBetween(at(20), at(25)) }),
              ])
              yield* TestClock.adjust("100 millis")
              yield* after(pane, [], (state) => Array.contains(state.tree.roots, "late"))

              const refilled = yield* show(pane, isFramed)
              const widened = yield* after(pane, ["timeline.scope"], showsAllTraces)
              const state = yield* after(pane, ["timeline.next"], selected("late"))

              expect([
                headerOf(refilled),
                Option.map(refilled.selection, (selection) => selection.spanId),
                headerOf(widened),
              ]).toEqual([
                "trace 1 of 1 · 1 span · 0–5.00ms · following",
                Option.some("late"),
                "1 trace · 1 span · 0–5.00ms · following",
              ])
              expect(Function.pipe(infoLines(state), Array.take(7), Array.drop(5))).toEqual([
                "start: +0ns from first span",
                "end: +5.00ms from first span",
              ])
              expect(Option.some(timelinePane(state).ruler.trimStart().slice(0, 4))).toEqual(Option.some("▏0ms"))

              yield* ingestAll([
                Fixtures.span({ spanId: "later", name: "later", status: Fixtures.succeededBetween(at(30), at(40)) }),
              ])
              yield* TestClock.adjust("100 millis")

              const followed = yield* after(pane, [], (current) => Array.contains(current.tree.roots, "later"))

              expect([windowOf(followed), boundsOf(followed)]).toEqual([Option.some([20, 40]), Option.some([20, 40])])
            }),
        )
      }

      it.effect(
        "evicting the oldest trace leaves the origin at its start, so offsets and ruler labels still count from it",
        () =>
          Effect.gen(function* () {
            const { pane } = yield* startTimeline(request)

            yield* ingestAll(laterRoots)
            yield* TestClock.adjust("100 millis")
            yield* after(pane, [], (state) => !Array.contains(state.tree.roots, "request"))

            const state = yield* after(pane, [], selected("later-0"))

            expect([Option.map(state.origin, millisOf), boundsOf(state)]).toEqual([
              Option.some(0),
              Option.some([20, 30]),
            ])
            expect(Function.pipe(infoLines(state), Array.take(7), Array.drop(5))).toEqual([
              "start: +20.00ms from first span",
              "end: +30.00ms from first span",
            ])
            expect(Option.some(timelinePane(state).ruler)).toEqual(Option.some("▏20ms     ▏25ms     "))
          }),
      )

      it.effect(
        "when not following, a window left outside the bounds by an evicted trace moves inside them at its length",
        () =>
          Effect.gen(function* () {
            const { pane } = yield* startTimeline(request)

            yield* after(pane, ["timeline.next", ...presses(3, "timeline.zoom-in")], windowIs(0, 1))
            yield* ingestAll(laterRoots)
            yield* TestClock.adjust("100 millis")

            const state = yield* after(pane, [], (current) => !Array.contains(current.tree.roots, "request"))

            expect([headerOf(state), boundsOf(state), windowOf(state)]).toEqual([
              "500 traces · 500 spans · 20.0ms–21.0ms of 20.0ms–30.0ms · zoomed · not following",
              Option.some([20, 30]),
              Option.some([20, 21]),
            ])
          }),
      )

      it.effect(
        "j and k in the details move a line cursor over the Selected span lines, y copies that line, and another span starts at the top",
        () =>
          Effect.gen(function* () {
            const { pane } = yield* startTimeline()

            yield* after(pane, ["timeline.prev", "timeline.expand", ...presses(2, "timeline.next")], selected("query"))

            const onStart = yield* after(pane, presses(5, "details.down"), (state) => state.details.line === 5)

            const atEnd = yield* after(pane, presses(40, "details.down"), (state) => state.details.line === 18)

            yield* pane.change({ focus: "details" })
            yield* TestComponent.press("selection.copy")

            const copied = yield* CommandRequests.CommandRequests.use((requests) => requests.next)

            const backUp = yield* after(pane, ["details.up"], (state) => state.details.line === 17)
            const other = yield* after(pane, ["timeline.next"], selected("render"))

            expect([underCursor(onStart), underCursor(atEnd), underCursor(backUp)]).toEqual([
              Option.some("start: +2.00ms from first span"),
              Option.some("parent: request"),
              Option.some("span: query"),
            ])
            expect(Option.flatMap(State.timelineDetailsSelected(atEnd), (shown) => shown.copy)).toEqual(
              Option.some({ name: "the parent span ID of db.query", text: "request" }),
            )
            expect(copied).toEqual(
              CommandRequests.CommandRequest.cases.Copy.make({ selected: State.timelineDetailsSelected(atEnd) }),
            )
            expect([other.details, Array.take(shownDetails(other), 2)]).toEqual([
              { line: 0, top: 0 },
              ["render", "OK · 2.00ms"],
            ])
          }),
      )

      it.effect(
        "each row shows its exact duration and outcome, and a running span's elapsed time grows with the clock",
        () =>
          Effect.gen(function* () {
            const { pane } = yield* startTimeline()

            const expanded = yield* after(
              pane,
              ["timeline.prev", "timeline.expand"],
              (state) => rowTexts(state).length === 5,
            )

            yield* TestClock.adjust("100 millis")

            const later = yield* after(pane, [], (state) => millisOf(state.now) === 112)

            expect([facts(expanded), facts(later)]).toEqual([
              ["8.00ms succeeded", "1.00ms succeeded", "4.00ms failed", "2.00ms succeeded", "2.00ms+ running"],
              ["8.00ms succeeded", "1.00ms succeeded", "4.00ms failed", "2.00ms succeeded", "102.00ms+ running"],
            ])
          }),
      )

      it.effect(
        "before any t the pane shows the Tree selection's trace, else the newest; after t the choice holds through hide and show",
        () =>
          Effect.gen(function* () {
            yield* TestClock.adjust("12 millis")
            yield* ingestAll([...request, poll])

            const pane = yield* startPane({ active: false })

            const framedOn = (scoped: (state: State.TimelineState) => boolean) =>
              show(pane, (shown) => isFramed(shown) && scoped(shown))

            yield* resize(pane, { columns: 57, rows: 20 }, (state) => state.tree.roots.length === 2)

            const newest = yield* framedOn(scopedTo("poll"))

            yield* hide(pane)
            yield* treeSelects(pane, "request")

            const followsTree = yield* framedOn(scopedTo("request"))
            const chosen = yield* after(pane, ["timeline.scope"], showsAllTraces)

            yield* hide(pane)
            yield* treeSelects(pane, "poll")

            const kept = yield* framedOn(showsAllTraces)

            expect([headerOf(newest), headerOf(followsTree), headerOf(chosen), headerOf(kept)]).toEqual([
              "trace 1 of 2 · 1 span · 0–2.00ms · following",
              "trace 2 of 2 · 4 spans · 0–8.00ms · following",
              "2 traces · 5 spans · 0–12.0ms · following",
              "2 traces · 5 spans · 0–12.0ms · following",
            ])
          }),
      )

      it.effect(
        "showing the pane selects the Tree's span inside its trace until a key chooses one, and the chosen span outlasts hide and show",
        () =>
          Effect.gen(function* () {
            yield* TestClock.adjust("12 millis")
            yield* ingestAll([...request, poll])

            const pane = yield* startPane({ active: false })

            yield* resize(pane, { columns: 57, rows: 20 }, (state) => state.tree.roots.length === 2)
            yield* treeSelects(pane, "query")

            const onQuery = yield* show(pane, selected("query"))
            const chosen = yield* after(pane, ["timeline.prev"], selected("auth"))

            yield* hide(pane)
            yield* treeSelects(pane, "render")

            const kept = yield* show(pane, (state) => isFramed(state) && selected("auth")(state))

            expect([rowTexts(onQuery), rowTexts(chosen), rowTexts(kept)]).toEqual([
              [" ▾ request", "   · auth", ">  · db.query", "   · render"],
              [" ▾ request", ">  · auth", "   · db.query", "   · render"],
              [" ▾ request", ">  · auth", "   · db.query", "   · render"],
            ])
          }),
      )

      it.effect(
        "a span chosen in one trace keeps its trace, zoom and details cursor through hide and show after the Tree selects another trace",
        () =>
          Effect.gen(function* () {
            yield* TestClock.adjust("12 millis")
            yield* ingestAll([...request, poll])

            const pane = yield* startPane({ active: false })

            yield* resize(pane, { columns: 57, rows: 20 }, (state) => state.tree.roots.length === 2)
            yield* treeSelects(pane, "query")
            yield* show(pane, selected("query"))

            const chosen = yield* after(
              pane,
              ["timeline.prev", "timeline.zoom-in", ...presses(3, "details.down")],
              (state) => selected("auth")(state) && !state.following && state.details.line === 3,
            )

            yield* hide(pane)
            yield* treeSelects(pane, "poll")

            const shown = yield* show(pane, isFramed)

            expect([headerOf(chosen), windowOf(chosen)]).toEqual([
              "trace 2 of 2 · 4 spans · 500µs–4.50ms of 0–8.00ms · zoomed · not following",
              Option.some([0.5, 4.5]),
            ])
            expect([headerOf(shown), windowOf(shown), rowTexts(shown), shown.details]).toEqual([
              "trace 2 of 2 · 4 spans · 500µs–4.50ms of 0–8.00ms · zoomed · not following",
              Option.some([0.5, 4.5]),
              [" ▾ request", ">  · auth", "   · db.query", "   · render"],
              { line: 3, top: 0 },
            ])
            expect(Array.take(shownDetails(shown), 2)).toEqual(["auth", "OK · 1.00ms"])
          }),
      )

      it.effect(
        "the details cursor stays on its span through tree changes and hide and show, and starts over when the span under it changes",
        () =>
          Effect.gen(function* () {
            const { pane } = yield* startTimeline()

            yield* after(pane, ["timeline.prev", ...presses(3, "details.down")], (state) => state.details.line === 3)
            yield* ingestAll([
              Fixtures.span({
                spanId: "audit",
                name: "audit",
                status: Fixtures.succeededBetween(at(8), at(9)),
                parent: underRequest,
              }),
            ])
            yield* TestClock.adjust("100 millis")

            const changed = yield* after(pane, [], (state) => SpanTree.find(state.tree, "audit").pipe(Option.isSome))

            yield* hide(pane)

            const hidden = yield* show(pane, isFramed)

            yield* ingestAll([
              Fixtures.span({
                spanId: "request",
                name: "request",
                status: Fixtures.succeededBetween(at(0), at(8)),
                parent: Fixtures.someParent(Fixtures.spanJson({ spanId: "edge", name: "edge" })),
              }),
            ])
            yield* TestClock.adjust("100 millis")

            const reassigned = yield* after(pane, [], (state) => !selected("request")(state))

            expect([
              changed.details.line,
              hidden.details.line,
              Option.map(reassigned.selection, (selection) => selection.spanId),
              reassigned.details,
            ]).toEqual([3, 3, Option.some("poll"), { line: 0, top: 0 }])
          }),
      )

      it.effect(
        "with 600 traces and a root of 1001 children it keeps 500 traces and 1000 children, and the overflow line follows the selection",
        () =>
          Effect.gen(function* () {
            const crowd = [
              Fixtures.span({
                spanId: "crowd",
                traceId: "crowd",
                name: "crowd",
                status: Fixtures.succeededBetween(at(0), at(5)),
              }),
              ...Array.makeBy(1001, (index) =>
                Fixtures.span({
                  spanId: `child-${index}`,
                  traceId: "crowd",
                  name: "child",
                  status: Fixtures.succeededBetween(at(1), at(2)),
                  parent: Fixtures.someParent(Fixtures.spanJson({ spanId: "crowd", traceId: "crowd", name: "crowd" })),
                }),
              ),
            ]

            const others = Array.makeBy(599, (index) =>
              Fixtures.span({
                spanId: `other-${index}`,
                traceId: `other-${index}`,
                name: "other",
                status: Fixtures.succeededBetween(at(0), at(1)),
              }),
            )

            const { pane } = yield* startTimeline([...others, ...crowd], 20)

            const crowded = yield* after(pane, ["timeline.expand"], (state) => HashSet.has(state.expanded, "crowd"))

            const deep = yield* after(pane, presses(600, "timeline.next"), (state) =>
              Option.exists(state.selection, (selection) => selection.index === 1099),
            )

            expect([
              headerOf(crowded).split(" · ").slice(0, 2),
              overflowHint(timelinePane(crowded).window),
              overflowHint(timelinePane(deep).window),
            ]).toEqual([
              ["500 traces", "1500 spans"],
              "rows 494–500 of 1500 · ↑ 493 above · ↓ 1000 below · selected 500",
              "rows 1094–1100 of 1500 · ↑ 1093 above · ↓ 400 below · selected 1100",
            ])
          }),
        30_000,
      )
    })
  })
}
