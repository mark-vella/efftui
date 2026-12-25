import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as HashSet from "effect/HashSet"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as TestClock from "effect/testing/TestClock"

import { CommandRequest, CommandRequests, commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { spanStores } from "@efftui/testing/remote-session.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { TraceScope } from "@efftui/tracer/TraceScope.ts"
import {
  externalSpanJson,
  failedBetween,
  reported,
  someParent,
  span,
  spanJson,
  startedAt,
  succeededBetween,
} from "@efftui/tracer/fixtures.ts"
import * as Details from "@efftui/ui/details.ts"
import { overflowHint } from "@efftui/ui/overflow.ts"
import { createEffectActor, send, waitFor } from "@xstate/effect"
import type { EffectActor } from "@xstate/effect"

import * as TimelineLayout from "./TimelineLayout.ts"
import { timelineMachine } from "./machine.ts"
import type { TimelineContext, TimelineEvent } from "./machine.ts"
import { timelinePane } from "./pane.ts"
import { timelineDetailsSelected, timelineSelected } from "./state.ts"

type TimelineActor = EffectActor<typeof timelineMachine>

const nanosPerMilli = 1_000_000

const at = (millis: number) => `${BigInt(Math.round(millis * 1000)) * 1000n}`

const millisOf = (nanos: bigint) => Number(nanos) / nanosPerMilli

const requestJson = spanJson({ spanId: "request", name: "request", status: succeededBetween(at(0), at(8)) })

const underRequest = someParent(requestJson)

const request = [
  span({ spanId: "request", name: "request", status: succeededBetween(at(0), at(8)) }),
  span({ spanId: "auth", name: "auth", status: succeededBetween(at(1), at(2)), parent: underRequest }),
  span({ spanId: "query", name: "db.query", status: failedBetween(at(2), at(6), "timeout"), parent: underRequest }),
  span({ spanId: "render", name: "render", status: succeededBetween(at(6), at(8)), parent: underRequest }),
]

const poll = span({ spanId: "poll", name: "poll", status: startedAt(at(10)) })

const laterRoots = Array.makeBy(SpanTree.maxRetainedRoots, (index) =>
  span({ spanId: `later-${index}`, name: "later", status: succeededBetween(at(20), at(30)) }),
)

const ingestAll = (messages: ReadonlyArray<SpanTree.Telemetry>) =>
  SpanStore.use((store) =>
    Effect.forEach(messages, (message) => store.ingest(reported(message)), { concurrency: 1, discard: true }),
  )

const windowOf = (context: TimelineContext) =>
  Option.map(context.framing, ({ window }) => [millisOf(window.start), millisOf(window.end)])

const boundsOf = (context: TimelineContext) =>
  Option.map(context.framing, ({ bounds }) => [millisOf(bounds.start), millisOf(bounds.end)])

const rowTexts = (context: TimelineContext) =>
  Array.map(timelinePane(context).rows, (row) => `${row.isSelected ? ">" : " "}${row.name}`)

const headerOf = (context: TimelineContext): string => timelinePane(context).summary.full

const lineText = Details.DetailLine.$match({
  Title: ({ text }) => text,
  Heading: ({ text }) => `# ${text}`,
  Text: ({ text }) => text,
  Fact: ({ label, value }) => `${label}: ${value}`,
  Hint: ({ text }) => text,
  Blank: () => "",
})

const infoLines = (context: TimelineContext) =>
  Array.filter(Array.map(timelinePane(context).details.full, lineText), (line) => line !== "")

const shownDetails = (context: TimelineContext) => {
  const pane = timelinePane(context)

  return Array.map(Array.drop(pane.details.full, pane.detailsTop), lineText)
}

const after = (
  actor: TimelineActor,
  events: ReadonlyArray<TimelineEvent>,
  settled: (context: TimelineContext) => boolean,
) =>
  Effect.forEach(events, (event) => send(actor, event), { concurrency: 1, discard: true }).pipe(
    Effect.andThen(waitFor(actor, (snapshot) => settled(snapshot.context))),
    Effect.map((snapshot) => snapshot.context),
  )

type KeyEvent = Exclude<
  TimelineEvent,
  {
    readonly type:
      | "TREE.CHANGED"
      | "CLOCK.TICKED"
      | "VIEWPORT.RESIZED"
      | "PANE.SHOWN"
      | "PANE.HIDDEN"
      | "TREE.SPAN_SELECTED"
  }
>

const press = (type: KeyEvent["type"]): KeyEvent => ({ type })

const presses = (count: number, type: KeyEvent["type"]) => Array.makeBy(count, () => press(type))

const isFramed = (context: TimelineContext) => Option.isSome(context.framing)

const showsAllTraces = (context: TimelineContext) => TraceScope.guards.AllTraces(context.scope)

const scopedTo = (rootId: string) => (context: TimelineContext) =>
  TraceScope.guards.Trace(context.scope) && context.scope.rootId === rootId

const selected = (spanId: string) => (context: TimelineContext) =>
  Option.exists(context.selection, (selection) => selection.spanId === spanId)

const windowIs = (start: number, end: number) => (context: TimelineContext) =>
  Option.exists(windowOf(context), ([shownStart, shownEnd]) => shownStart === start && shownEnd === end)

const startTimeline = Effect.fnUntraced(function* (
  messages: ReadonlyArray<SpanTree.Telemetry> = [...request, poll],
  rows = 20,
) {
  yield* TestClock.adjust("12 millis")
  yield* ingestAll(messages)

  const actor = yield* createEffectActor(timelineMachine)

  yield* after(actor, [{ type: "PANE.SHOWN" }, { type: "VIEWPORT.RESIZED", columns: 57, rows }], isFramed)

  const context = yield* after(
    actor,
    [press("SCOPE.TOGGLE")],
    (current) => isFramed(current) && showsAllTraces(current),
  )

  return { actor, context }
})

const finalFrame = (context: TimelineContext) =>
  isFramed(context) &&
  selected("request")(context) &&
  Option.exists(SpanTree.find(context.tree, "request"), (node) => node.children.length === 3)

const timingOf = (context: TimelineContext) => Array.filter(infoLines(context), (line) => /^(start|end):/.test(line))

const underCursor = (context: TimelineContext) =>
  Option.flatMap(timelinePane(context).detailsCursor, (line) =>
    Array.get(Array.map(timelinePane(context).details.full, lineText), line),
  )

const facts = (context: TimelineContext) =>
  Array.map(timelinePane(context).rows, (row) => `${row.duration} ${row.outcome}`)

for (const { where, layer } of spanStores) {
  describe(where, () => {
    const it = testEffect(Layer.mergeAll(layer, commandRequestsLayer))

    describe("timelineMachine", () => {
      it.effect(
        "the store's traces are framed from the earliest start to now while a span runs, following, with the newest root selected",
        () =>
          Effect.gen(function* () {
            const { context } = yield* startTimeline()

            expect(windowOf(context)).toEqual(Option.some([0, 12]))
            expect(headerOf(context)).toBe("2 traces · 5 spans · 0–12.0ms · following")
            expect(rowTexts(context)).toEqual([" ▸ request", ">· poll"])
            expect(Array.take(infoLines(context), 2)).toEqual(["poll", "RUNNING · 2.00ms+"])
          }),
      )

      it.effect("k selects the oldest trace's root, whose info shows its timing, ids and missing location", () =>
        Effect.gen(function* () {
          const { actor } = yield* startTimeline()
          const context = yield* after(actor, [press("CURSOR.PREV")], selected("request"))

          expect(rowTexts(context)).toEqual([">▸ request", " · poll"])
          expect(infoLines(context)).toEqual([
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

      it.effect("a failed span's info lists its error after its timing", () =>
        Effect.gen(function* () {
          const { actor } = yield* startTimeline()

          const context = yield* after(
            actor,
            [press("CURSOR.PREV"), press("ROW.EXPAND"), ...presses(2, "CURSOR.NEXT")],
            selected("query"),
          )

          expect(Array.take(infoLines(context), 7)).toEqual([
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
            const { actor } = yield* startTimeline()

            const expanded = yield* after(
              actor,
              [press("CURSOR.PREV"), press("ROW.EXPAND")],
              (context) => rowTexts(context).length === 5,
            )

            const onChild = yield* after(actor, presses(2, "CURSOR.NEXT"), selected("query"))
            const onParent = yield* after(actor, [press("ROW.EXPAND"), press("ROW.COLLAPSE")], selected("request"))
            const collapsed = yield* after(actor, [press("ROW.COLLAPSE")], (context) => rowTexts(context).length === 2)

            expect(rowTexts(expanded)).toEqual([">▾ request", "   · auth", "   · db.query", "   · render", " · poll"])
            expect(rowTexts(onChild)).toEqual([" ▾ request", "   · auth", ">  · db.query", "   · render", " · poll"])
            expect(rowTexts(onParent)).toEqual([">▾ request", "   · auth", "   · db.query", "   · render", " · poll"])
            expect(rowTexts(collapsed)).toEqual([">▸ request", " · poll"])
          }),
      )

      it.effect("g selects the newest trace's root", () =>
        Effect.gen(function* () {
          const { actor } = yield* startTimeline()

          yield* after(actor, [press("CURSOR.PREV")], selected("request"))

          const context = yield* after(actor, [press("CURSOR.NEWEST")], selected("poll"))

          expect(rowTexts(context)).toEqual([" ▸ request", ">· poll"])
        }),
      )

      it.effect(
        "zooming in keeps the selected span's start in place and stops following; zooming out stops at the whole trace",
        () =>
          Effect.gen(function* () {
            const { actor } = yield* startTimeline()

            yield* after(actor, [press("CURSOR.PREV"), press("ROW.EXPAND"), press("CURSOR.NEXT")], selected("auth"))

            const zoomedIn = yield* after(actor, [press("WINDOW.ZOOM_IN")], windowIs(0.5, 6.5))
            const zoomedOut = yield* after(actor, [press("WINDOW.ZOOM_OUT")], windowIs(0, 12))
            const atMost = yield* after(actor, [press("WINDOW.ZOOM_OUT"), press("CURSOR.PREV")], selected("request"))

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
            const { actor, context } = yield* startTimeline([
              ...request,
              span({
                spanId: "local",
                name: "local",
                status: succeededBetween(at(9), at(12)),
                parent: someParent(externalSpanJson("remote")),
              }),
            ])

            expect(Option.map(context.selection, ({ spanId }) => spanId)).toEqual(Option.some("remote"))

            const zoomed = yield* after(actor, [press("WINDOW.ZOOM_IN")], windowIs(3, 9))
            const later = yield* after(actor, [press("WINDOW.PAN_LATER")], windowIs(4.5, 10.5))
            const atEnd = yield* after(actor, presses(3, "WINDOW.PAN_LATER"), windowIs(6, 12))
            const atStart = yield* after(actor, presses(5, "WINDOW.PAN_EARLIER"), windowIs(0, 6))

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
          const { actor } = yield* startTimeline()

          yield* after(actor, presses(2, "WINDOW.ZOOM_IN"), windowIs(7.5, 10.5))

          const fitted = yield* after(actor, [press("WINDOW.FIT")], windowIs(0, 12))

          yield* TestClock.adjust("100 millis")

          const grown = yield* after(actor, [], (context) => millisOf(context.now) === 112)

          expect([windowOf(fitted), headerOf(fitted)]).toEqual([
            Option.some([0, 12]),
            "2 traces · 5 spans · 0–12.0ms · following",
          ])
          expect(windowOf(grown)).toEqual(Option.some([0, 112]))
        }),
      )

      it.effect("while following, a fitted window grows with a running span at every tick", () =>
        Effect.gen(function* () {
          const { actor } = yield* startTimeline()

          yield* TestClock.adjust("100 millis")

          const grown = yield* after(actor, [], windowIs(0, 112))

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
            const { actor } = yield* startTimeline()

            yield* after(actor, [press("WINDOW.ZOOM_IN")], windowIs(5, 11))

            const following = yield* after(actor, [press("FOLLOW.TOGGLE")], windowIs(6, 12))

            yield* TestClock.adjust("100 millis")

            const slid = yield* after(actor, [], windowIs(106, 112))

            expect([windowOf(following), following.following]).toEqual([Option.some([6, 12]), true])
            expect(windowOf(slid)).toEqual(Option.some([106, 112]))
          }),
      )

      it.effect("when not following, the window holds still while the running span stretches the bounds", () =>
        Effect.gen(function* () {
          const { actor } = yield* startTimeline()

          yield* after(actor, [press("WINDOW.ZOOM_IN")], windowIs(5, 11))
          yield* TestClock.adjust("100 millis")

          const held = yield* after(actor, [], (context) => millisOf(context.now) === 112)

          expect([boundsOf(held), windowOf(held)]).toEqual([Option.some([0, 112]), Option.some([5, 11])])
        }),
      )

      it.effect("with no span running the clock is not read again, so now stays at the last tree change", () =>
        Effect.gen(function* () {
          const { actor } = yield* startTimeline(request)

          yield* TestClock.adjust("1 second")

          const context = yield* after(actor, [press("WINDOW.FIT")], isFramed)

          expect([millisOf(context.now), windowOf(context)]).toEqual([12, Option.some([0, 8])])
        }),
      )

      it.effect("the clock stops when the last running span ends, so now stays at that tree change", () =>
        Effect.gen(function* () {
          const { actor } = yield* startTimeline()

          yield* ingestAll([span({ spanId: "poll", name: "poll", status: succeededBetween(at(10), at(12)) })])
          yield* TestClock.adjust("100 millis")
          yield* after(actor, [], (context) => !TimelineLayout.isRunning(context.tree, context.scope))
          yield* TestClock.adjust("1 second")

          const context = yield* after(actor, [press("WINDOW.FIT")], isFramed)

          expect([millisOf(context.now), boundsOf(context), windowOf(context)]).toEqual([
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

            const actor = yield* createEffectActor(timelineMachine)

            const hidden = yield* after(
              actor,
              [{ type: "VIEWPORT.RESIZED", columns: 57, rows: 20 }],
              (context) => context.tree.roots.length === 2,
            )

            yield* TestClock.adjust("1 second")

            const later = yield* after(
              actor,
              [{ type: "VIEWPORT.RESIZED", columns: 57, rows: 21 }],
              (context) => context.body.rows === 21,
            )

            const shown = yield* after(actor, [{ type: "PANE.SHOWN" }], windowIs(10, 1012))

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
          const { actor } = yield* startTimeline()

          yield* after(
            actor,
            [{ type: "PANE.HIDDEN" }, { type: "VIEWPORT.RESIZED", columns: 57, rows: 21 }],
            (context) => context.body.rows === 21,
          )
          yield* TestClock.adjust("1 second")

          const hidden = yield* after(
            actor,
            [{ type: "VIEWPORT.RESIZED", columns: 57, rows: 22 }],
            (context) => context.body.rows === 22,
          )

          const shown = yield* after(actor, [{ type: "PANE.SHOWN" }], windowIs(0, 1012))

          expect([millisOf(hidden.now), windowOf(hidden)]).toEqual([12, Option.some([0, 12])])
          expect(windowOf(shown)).toEqual(Option.some([0, 1012]))
        }),
      )

      it.effect("t narrows to the selected span's trace, fitted to it, and t again shows every trace", () =>
        Effect.gen(function* () {
          const { actor } = yield* startTimeline()

          yield* after(actor, [press("CURSOR.PREV"), ...presses(3, "WINDOW.ZOOM_IN")], windowIs(0, 1.5))

          const narrowed = yield* after(actor, [press("SCOPE.TOGGLE")], scopedTo("request"))

          const widened = yield* after(actor, [press("SCOPE.TOGGLE")], showsAllTraces)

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
          const { actor } = yield* startTimeline()

          yield* after(actor, [press("WINDOW.ZOOM_IN")], windowIs(5, 11))

          const widened = yield* after(actor, presses(2, "SCOPE.TOGGLE"), windowIs(0, 12))

          yield* TestClock.adjust("100 millis")

          const grown = yield* after(actor, [], (context) => millisOf(context.now) === 112)

          expect(headerOf(widened)).toBe("2 traces · 5 spans · 0–12.0ms · following")
          expect(windowOf(grown)).toEqual(Option.some([0, 112]))
        }),
      )

      it.effect(
        "emptying the store clears the selection, the scope and the frame, and spans arriving afterwards start afresh on their root",
        () =>
          Effect.gen(function* () {
            const { actor } = yield* startTimeline()
            const store = yield* SpanStore

            yield* after(actor, [press("CURSOR.NEWEST"), press("SCOPE.TOGGLE")], windowIs(10, 12))
            yield* store.reset
            yield* TestClock.adjust("100 millis")

            const emptied = yield* after(actor, [], (context) => !isFramed(context))

            yield* ingestAll(request)
            yield* TestClock.adjust("100 millis")

            const refilled = yield* after(actor, [], isFramed)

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
          const { actor } = yield* startTimeline([...request, poll], 15)

          yield* after(
            actor,
            [press("CURSOR.PREV"), press("ROW.EXPAND")],
            (context) => HashSet.size(context.expanded) === 1,
          )

          const scrolled = yield* after(actor, presses(4, "CURSOR.NEXT"), selected("poll"))

          expect(rowTexts(scrolled)).toEqual(["   · db.query", "   · render", ">· poll"])
        }),
      )

      it.effect(
        "the selected span copies its span ID and reveals the place its trace attribute names, or says it has none",
        () =>
          Effect.gen(function* () {
            const located = span({
              spanId: "located",
              name: "located",
              status: succeededBetween(at(9), at(11)),
              attributes: `[["@effect/devtools/trace","located (/app/src/db.ts:12:5)"]]`,
            })

            const { actor } = yield* startTimeline([...request, located])

            const missing = yield* after(actor, [press("CURSOR.PREV")], selected("request"))
            const found = yield* after(actor, [press("CURSOR.NEXT")], selected("located"))

            expect([timelineSelected(missing), timelineSelected(found)]).toEqual([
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
          const actor = yield* createEffectActor(timelineMachine)

          yield* after(
            actor,
            [{ type: "PANE.SHOWN" }, { type: "VIEWPORT.RESIZED", columns: 57, rows: 20 }, press("CURSOR.NEXT")],
            (context) => context.body.rows === 20 && actor.getSnapshot().matches("shown"),
          )
          yield* ingestAll(request)

          yield* TestClock.adjust("100 millis").pipe(
            Effect.repeat({ until: () => finalFrame(actor.getSnapshot().context) }),
          )
          const context = yield* after(actor, [], finalFrame)

          expect(rowTexts(context)).toEqual([">▸ request"])
        }),
      )

      it.effect("with no spans nothing is selected, so there is nothing to copy or reveal", () =>
        Effect.gen(function* () {
          const actor = yield* createEffectActor(timelineMachine)

          const context = yield* after(
            actor,
            [{ type: "PANE.SHOWN" }, { type: "VIEWPORT.RESIZED", columns: 57, rows: 20 }],
            (current) => current.body.rows === 20 && actor.getSnapshot().matches("shown"),
          )

          expect([timelineSelected(context), infoLines(context)]).toEqual([Option.none(), ["No span selected."]])
        }),
      )

      it.effect(
        "copy and reveal sent right after a selection move request the span the selection moved to, in order",
        () =>
          Effect.gen(function* () {
            const { actor } = yield* startTimeline()
            const requests = yield* CommandRequests

            actor.send(press("CURSOR.PREV"))
            actor.send(press("CURSOR.NEXT"))
            actor.send(press("VALUE.COPY"))
            actor.send(press("LOCATION.REVEAL"))

            const selectedPoll = Option.some({
              copy: Option.some({ name: "the span ID of poll", text: "poll" }),
              location: Result.fail("poll has no usable source location in its reported attributes"),
            })

            expect([yield* requests.next, yield* requests.next]).toEqual([
              CommandRequest.cases.Copy.make({ selected: selectedPoll }),
              CommandRequest.cases.Reveal.make({ selected: selectedPoll }),
            ])
          }),
      )

      it.effect("the selection stays on its span when a new child appears above it", () =>
        Effect.gen(function* () {
          const { actor } = yield* startTimeline()

          yield* after(
            actor,
            [press("CURSOR.PREV"), press("ROW.EXPAND"), press("CURSOR.NEWEST")],
            (context) => selected("poll")(context) && rowTexts(context).length === 5,
          )
          yield* ingestAll([
            span({ spanId: "audit", name: "audit", status: succeededBetween(at(8), at(9)), parent: underRequest }),
          ])
          yield* TestClock.adjust("100 millis")

          const context = yield* after(actor, [], (current) => rowTexts(current).length === 6)

          expect(rowTexts(context)).toEqual([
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
          const { actor } = yield* startTimeline()

          yield* after(actor, [press("CURSOR.NEWEST"), press("SCOPE.TOGGLE")], scopedTo("poll"))
          yield* ingestAll([span({ spanId: "poll", name: "poll", status: startedAt(at(10)), parent: underRequest })])
          yield* TestClock.adjust("100 millis")

          const context = yield* after(actor, [], (current) => current.tree.roots.length === 1)

          expect([headerOf(context), rowTexts(context)]).toEqual([
            "1 trace · 5 spans · 0–112ms · following",
            [">▸ request"],
          ])
        }),
      )

      it.effect("a span name holding a terminal escape and a line break shows them as spaces in its row", () =>
        Effect.gen(function* () {
          const { context } = yield* startTimeline([
            span({ spanId: "evil", name: String.raw`evil\u001b[41mRED\nname`, status: succeededBetween(at(1), at(2)) }),
          ])

          expect(rowTexts(context)).toEqual([">· evil [41mRED name"])
        }),
      )

      it.effect("a shorter pane scrolls the rows so the selected span stays in view", () =>
        Effect.gen(function* () {
          const { actor } = yield* startTimeline()

          yield* after(
            actor,
            [press("CURSOR.PREV"), press("ROW.EXPAND"), press("CURSOR.NEWEST")],
            (context) => selected("poll")(context) && rowTexts(context).length === 5,
          )

          const context = yield* after(
            actor,
            [{ type: "VIEWPORT.RESIZED", columns: 57, rows: 14 }],
            (current) => current.body.rows === 14,
          )

          expect(rowTexts(context)).toEqual(["   · db.query", "   · render", ">· poll"])
        }),
      )

      it.effect("spans arriving after the store empties count their offsets from the new earliest start", () =>
        Effect.gen(function* () {
          const { actor } = yield* startTimeline()
          const store = yield* SpanStore

          yield* store.reset
          yield* TestClock.adjust("100 millis")
          yield* after(actor, [], (context) => !isFramed(context))
          yield* ingestAll([span({ spanId: "late", name: "late", status: succeededBetween(at(20), at(25)) })])
          yield* TestClock.adjust("100 millis")

          const context = yield* after(actor, [press("CURSOR.NEXT")], selected("late"))

          expect(Array.drop(Array.take(infoLines(context), 7), 4)).toEqual([
            "# Timing",
            "start: +0ns from trace root",
            "end: +5.00ms from trace root",
          ])
          expect(Option.some(timelinePane(context).ruler.trimStart().slice(0, 4))).toEqual(Option.some("▏0ms"))
        }),
      )

      for (const { name, messages, root, child, timing } of [
        {
          name: "a child that starts before its root counts back from the root's start",
          messages: [
            span({ spanId: "late", name: "late", status: succeededBetween(at(10), at(20)) }),
            span({
              spanId: "early",
              name: "early",
              status: succeededBetween(at(5), at(15)),
              parent: someParent(spanJson({ spanId: "late", name: "late", status: succeededBetween(at(10), at(20)) })),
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
            span({
              spanId: "local",
              name: "local",
              status: succeededBetween(at(10), at(15)),
              parent: someParent(externalSpanJson("remote")),
            }),
            span({
              spanId: "after",
              name: "after",
              status: succeededBetween(at(12), at(20)),
              parent: someParent(externalSpanJson("remote")),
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

            const actor = yield* createEffectActor(timelineMachine)

            yield* after(
              actor,
              [{ type: "PANE.SHOWN" }, { type: "VIEWPORT.RESIZED", columns: 100, rows: 20 }],
              (context) => isFramed(context) && context.body.columns === 100,
            )

            const onRoot = yield* after(actor, [press("CURSOR.NEXT")], selected(root))

            const onChild = yield* after(actor, [press("ROW.EXPAND"), press("CURSOR.NEXT")], selected(child))

            expect({
              summary: headerOf(onRoot),
              ruler: timelinePane(onRoot).ruler.trimEnd(),
              root: timingOf(onRoot),
              child: timingOf(onChild),
            }).toEqual(timing)
          }),
        )
      }

      for (const { pane, hiddenDuringReset } of [
        { pane: "shown", hiddenDuringReset: [] },
        { pane: "hidden", hiddenDuringReset: [{ type: "PANE.HIDDEN" }] },
      ] as const) {
        it.effect(
          `a reset followed by a span within one tree interval starts afresh and following while the pane is ${pane}`,
          () =>
            Effect.gen(function* () {
              const { actor } = yield* startTimeline()
              const store = yield* SpanStore

              yield* after(
                actor,
                [press("CURSOR.NEWEST"), press("SCOPE.TOGGLE"), press("WINDOW.ZOOM_IN"), ...hiddenDuringReset],
                (context) => scopedTo("poll")(context) && !context.following,
              )
              yield* store.reset
              yield* ingestAll([span({ spanId: "late", name: "late", status: succeededBetween(at(20), at(25)) })])
              yield* TestClock.adjust("100 millis")
              yield* after(actor, [], (context) => Array.contains(context.tree.roots, "late"))

              const refilled = yield* after(actor, [{ type: "PANE.SHOWN" }], isFramed)
              const widened = yield* after(actor, [press("SCOPE.TOGGLE")], showsAllTraces)
              const context = yield* after(actor, [press("CURSOR.NEXT")], selected("late"))

              expect([
                headerOf(refilled),
                Option.map(refilled.selection, ({ spanId }) => spanId),
                headerOf(widened),
              ]).toEqual([
                "trace 1 of 1 · 1 span · 0–5.00ms · following",
                Option.some("late"),
                "1 trace · 1 span · 0–5.00ms · following",
              ])
              expect(Array.drop(Array.take(infoLines(context), 7), 5)).toEqual([
                "start: +0ns from first span",
                "end: +5.00ms from first span",
              ])
              expect(Option.some(timelinePane(context).ruler.trimStart().slice(0, 4))).toEqual(Option.some("▏0ms"))

              yield* ingestAll([span({ spanId: "later", name: "later", status: succeededBetween(at(30), at(40)) })])
              yield* TestClock.adjust("100 millis")

              const followed = yield* after(actor, [], (current) => Array.contains(current.tree.roots, "later"))

              expect([windowOf(followed), boundsOf(followed)]).toEqual([Option.some([20, 40]), Option.some([20, 40])])
            }),
        )
      }

      it.effect(
        "evicting the oldest trace leaves the origin at its start, so offsets and ruler labels still count from it",
        () =>
          Effect.gen(function* () {
            const { actor } = yield* startTimeline(request)

            yield* ingestAll(laterRoots)
            yield* TestClock.adjust("100 millis")
            yield* after(actor, [], (context) => !Array.contains(context.tree.roots, "request"))

            const context = yield* after(actor, [press("CURSOR.NEXT")], selected("later-0"))

            expect([Option.map(context.origin, millisOf), boundsOf(context)]).toEqual([
              Option.some(0),
              Option.some([20, 30]),
            ])
            expect(Array.drop(Array.take(infoLines(context), 7), 5)).toEqual([
              "start: +20.00ms from first span",
              "end: +30.00ms from first span",
            ])
            expect(Option.some(timelinePane(context).ruler)).toEqual(Option.some("▏20ms     ▏25ms     "))
          }),
      )

      it.effect(
        "when not following, a window left outside the bounds by an evicted trace moves inside them at its length",
        () =>
          Effect.gen(function* () {
            const { actor } = yield* startTimeline(request)

            yield* after(actor, [press("CURSOR.NEXT"), ...presses(3, "WINDOW.ZOOM_IN")], windowIs(0, 1))
            yield* ingestAll(laterRoots)
            yield* TestClock.adjust("100 millis")

            const context = yield* after(actor, [], (current) => !Array.contains(current.tree.roots, "request"))

            expect([headerOf(context), boundsOf(context), windowOf(context)]).toEqual([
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
            const { actor } = yield* startTimeline()

            yield* after(
              actor,
              [press("CURSOR.PREV"), press("ROW.EXPAND"), ...presses(2, "CURSOR.NEXT")],
              selected("query"),
            )

            const onStart = yield* after(
              actor,
              presses(5, "DETAILS.SCROLL_DOWN"),
              (context) => context.details.line === 5,
            )

            const atEnd = yield* after(
              actor,
              presses(40, "DETAILS.SCROLL_DOWN"),
              (context) => context.details.line === 18,
            )

            const backUp = yield* after(actor, [press("DETAILS.SCROLL_UP")], (context) => context.details.line === 17)
            const other = yield* after(actor, [press("CURSOR.NEXT")], selected("render"))

            expect([underCursor(onStart), underCursor(atEnd), underCursor(backUp)]).toEqual([
              Option.some("start: +2.00ms from first span"),
              Option.some("parent: request"),
              Option.some("span: query"),
            ])
            expect(Option.flatMap(timelineDetailsSelected(atEnd), (shown) => shown.copy)).toEqual(
              Option.some({ name: "the parent span ID of db.query", text: "request" }),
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
            const { actor } = yield* startTimeline()

            const expanded = yield* after(
              actor,
              [press("CURSOR.PREV"), press("ROW.EXPAND")],
              (context) => rowTexts(context).length === 5,
            )

            yield* TestClock.adjust("100 millis")

            const later = yield* after(actor, [], (context) => millisOf(context.now) === 112)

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

            const actor = yield* createEffectActor(timelineMachine)

            const show = (scoped: (context: TimelineContext) => boolean) =>
              after(actor, [{ type: "PANE.SHOWN" }], (shown) => isFramed(shown) && scoped(shown))

            const hide = after(actor, [{ type: "PANE.HIDDEN" }], () => actor.getSnapshot().matches("hidden"))

            yield* after(
              actor,
              [{ type: "VIEWPORT.RESIZED", columns: 57, rows: 20 }],
              (context) => context.tree.roots.length === 2,
            )

            const newest = yield* show(scopedTo("poll"))

            yield* hide
            yield* after(actor, [{ type: "TREE.SPAN_SELECTED", spanId: Option.some("request") }], (context) =>
              Option.contains(context.treeSpan, "request"),
            )

            const followsTree = yield* show(scopedTo("request"))
            const chosen = yield* after(actor, [press("SCOPE.TOGGLE")], showsAllTraces)

            yield* hide
            yield* after(actor, [{ type: "TREE.SPAN_SELECTED", spanId: Option.some("poll") }], (context) =>
              Option.contains(context.treeSpan, "poll"),
            )

            const kept = yield* show(showsAllTraces)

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

            const actor = yield* createEffectActor(timelineMachine)

            const hide = after(actor, [{ type: "PANE.HIDDEN" }], () => actor.getSnapshot().matches("hidden"))

            const treeSelects = (spanId: string) =>
              after(actor, [{ type: "TREE.SPAN_SELECTED", spanId: Option.some(spanId) }], (context) =>
                Option.contains(context.treeSpan, spanId),
              )

            yield* after(
              actor,
              [{ type: "VIEWPORT.RESIZED", columns: 57, rows: 20 }],
              (context) => context.tree.roots.length === 2,
            )
            yield* treeSelects("query")

            const onQuery = yield* after(actor, [{ type: "PANE.SHOWN" }], selected("query"))
            const chosen = yield* after(actor, [press("CURSOR.PREV")], selected("auth"))

            yield* hide
            yield* treeSelects("render")

            const kept = yield* after(
              actor,
              [{ type: "PANE.SHOWN" }],
              (context) => isFramed(context) && selected("auth")(context),
            )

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

            const actor = yield* createEffectActor(timelineMachine)

            yield* after(
              actor,
              [
                { type: "VIEWPORT.RESIZED", columns: 57, rows: 20 },
                { type: "TREE.SPAN_SELECTED", spanId: Option.some("query") },
              ],
              (context) => context.tree.roots.length === 2 && Option.contains(context.treeSpan, "query"),
            )
            yield* after(actor, [{ type: "PANE.SHOWN" }], selected("query"))

            const chosen = yield* after(
              actor,
              [press("CURSOR.PREV"), press("WINDOW.ZOOM_IN"), ...presses(3, "DETAILS.SCROLL_DOWN")],
              (context) => selected("auth")(context) && !context.following && context.details.line === 3,
            )

            yield* after(actor, [{ type: "PANE.HIDDEN" }], () => actor.getSnapshot().matches("hidden"))
            yield* after(actor, [{ type: "TREE.SPAN_SELECTED", spanId: Option.some("poll") }], (context) =>
              Option.contains(context.treeSpan, "poll"),
            )

            const shown = yield* after(
              actor,
              [{ type: "PANE.SHOWN" }],
              (context) => isFramed(context) && actor.getSnapshot().matches("shown"),
            )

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
            const { actor } = yield* startTimeline()

            yield* after(
              actor,
              [press("CURSOR.PREV"), ...presses(3, "DETAILS.SCROLL_DOWN")],
              (context) => context.details.line === 3,
            )
            yield* ingestAll([
              span({ spanId: "audit", name: "audit", status: succeededBetween(at(8), at(9)), parent: underRequest }),
            ])
            yield* TestClock.adjust("100 millis")

            const changed = yield* after(actor, [], (context) =>
              SpanTree.find(context.tree, "audit").pipe(Option.isSome),
            )

            const hidden = yield* after(
              actor,
              [{ type: "PANE.HIDDEN" }, { type: "PANE.SHOWN" }],
              (context) => isFramed(context) && actor.getSnapshot().matches("shown"),
            )

            yield* ingestAll([
              span({
                spanId: "request",
                name: "request",
                status: succeededBetween(at(0), at(8)),
                parent: someParent(spanJson({ spanId: "edge", name: "edge" })),
              }),
            ])
            yield* TestClock.adjust("100 millis")

            const reassigned = yield* after(actor, [], (context) => !selected("request")(context))

            expect([
              changed.details.line,
              hidden.details.line,
              Option.map(reassigned.selection, ({ spanId }) => spanId),
              reassigned.details,
            ]).toEqual([3, 3, Option.some("poll"), { line: 0, top: 0 }])
          }),
      )

      it.effect(
        "with 600 traces and a root of 1001 children it keeps 500 traces and 1000 children, and the overflow line follows the selection",
        () =>
          Effect.gen(function* () {
            const crowd = [
              span({ spanId: "crowd", traceId: "crowd", name: "crowd", status: succeededBetween(at(0), at(5)) }),
              ...Array.makeBy(1001, (index) =>
                span({
                  spanId: `child-${index}`,
                  traceId: "crowd",
                  name: "child",
                  status: succeededBetween(at(1), at(2)),
                  parent: someParent(spanJson({ spanId: "crowd", traceId: "crowd", name: "crowd" })),
                }),
              ),
            ]

            const others = Array.makeBy(599, (index) =>
              span({
                spanId: `other-${index}`,
                traceId: `other-${index}`,
                name: "other",
                status: succeededBetween(at(0), at(1)),
              }),
            )

            const { actor } = yield* startTimeline([...others, ...crowd], 20)

            const crowded = yield* after(actor, [press("ROW.EXPAND")], (context) =>
              HashSet.has(context.expanded, "crowd"),
            )

            const deep = yield* after(actor, presses(600, "CURSOR.NEXT"), (context) =>
              Option.exists(context.selection, ({ index }) => index === 1099),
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
