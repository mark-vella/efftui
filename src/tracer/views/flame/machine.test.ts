import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as TestClock from "effect/testing/TestClock"

import { commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { SpanFeed, spanStores } from "@efftui/testing/remote-session.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { TraceScope } from "@efftui/tracer/TraceScope.ts"
import { noParent, someParent, span, spanJson, startedAt, succeededBetween, reported } from "@efftui/tracer/fixtures.ts"
import * as Details from "@efftui/ui/details.ts"
import { createEffectActor, send, waitFor } from "@xstate/effect"
import type { EffectActor } from "@xstate/effect"

import { flameMachine } from "./machine.ts"
import type { FlameContext, FlameEvent } from "./machine.ts"
import { flamePane } from "./pane.ts"

type FlameActor = EffectActor<typeof flameMachine>

const at = (millis: number) => `${BigInt(millis) * 1_000_000n}`

const millisOf = (nanos: bigint) => Number(nanos) / 1_000_000

const ingestAll = (messages: ReadonlyArray<SpanTree.Telemetry>) =>
  SpanFeed.use((feed) => feed.ingestAll(Array.map(messages, (message) => reported(message))))

const request = (rootId: string, start: number) => [
  span({ spanId: rootId, name: "request", status: succeededBetween(at(start), at(start + 10)) }),
  span({
    spanId: `${rootId}-query`,
    name: "db.query",
    status: succeededBetween(at(start + 2), at(start + 6)),
    parent: someParent(spanJson({ spanId: rootId, name: "request" })),
  }),
]

const laterRequests = Array.flatMap(Array.range(1, SpanTree.maxRetainedRoots), (index) => request(`later-${index}`, 20))

const chain = Array.map(Array.range(0, 7), (depth) =>
  span({
    spanId: `d${depth}`,
    name: `d${depth}`,
    status: succeededBetween(at(0), at(10)),
    parent: depth === 0 ? noParent : someParent(spanJson({ spanId: `d${depth - 1}`, name: `d${depth - 1}` })),
  }),
)

const after = (actor: FlameActor, events: ReadonlyArray<FlameEvent>, settled: (context: FlameContext) => boolean) =>
  Effect.forEach(events, (event) => send(actor, event), { concurrency: 1, discard: true }).pipe(
    Effect.andThen(waitFor(actor, (snapshot) => settled(snapshot.context))),
    Effect.map((snapshot) => snapshot.context),
  )

const presses = (count: number, type: "BOX.CHILD" | "BOX.PARENT"): ReadonlyArray<FlameEvent> =>
  Array.makeBy(count, () => ({ type }))

const startFlame = Effect.fnUntraced(function* (messages: ReadonlyArray<SpanTree.Telemetry>, rows = 10) {
  yield* TestClock.adjust("12 millis")
  yield* ingestAll(messages)

  const actor = yield* createEffectActor(flameMachine)

  yield* after(
    actor,
    [{ type: "PANE.SHOWN" }, { type: "VIEWPORT.RESIZED", columns: 40, rows }],
    ({ tree, body }) => tree.roots.length > 0 && body.columns === 40,
  )

  return actor
})

const headerOf = (context: FlameContext): string => flamePane(context).title

const lineText = (context: FlameContext, index: number) =>
  Option.match(Array.get(flamePane(context).details.full, index), {
    onNone: () => "",
    onSome: Details.DetailLine.$match({
      Title: ({ text }) => text,
      Heading: ({ text }) => text,
      Text: ({ text }) => text,
      Fact: ({ label, value }) => `${label}: ${value}`,
      Hint: ({ text }) => text,
      Blank: () => "",
    }),
  })

const pathOf = (context: FlameContext): string => lineText(context, 0)

const rowTexts = (context: FlameContext) =>
  Array.map(flamePane(context).rows, (row) =>
    Array.join(
      Array.map(row.runs, ({ text, fill }) => (fill === "selected" ? `[${text.trimEnd()}]` : text)),
      "",
    ).trimEnd(),
  )

const totalFigure = (context: FlameContext): ReadonlyArray<string> =>
  Array.filter(lineText(context, 1).split(" · "), (part) => part.startsWith("total"))

const scrolled = (top: number) => (context: FlameContext) => context.detailsTop === top

for (const { where, layer } of spanStores) {
  describe(where, () => {
    const it = testEffect(Layer.mergeAll(layer, commandRequestsLayer))

    describe("flameMachine", () => {
      it.effect(
        "when the trace t shows leaves the store, every trace shows, with the selection and zoom on their name paths",
        () =>
          Effect.gen(function* () {
            const actor = yield* startFlame(request("first", 0))

            const zoomed = yield* after(
              actor,
              [{ type: "SCOPE.TOGGLE" }, { type: "BOX.CHILD" }, { type: "ZOOM.IN" }],
              ({ zoom }) => zoom.length === 1,
            )

            yield* ingestAll(laterRequests)
            yield* TestClock.adjust("100 millis")

            const evicted = yield* after(actor, [], ({ tree }) => !Array.contains(tree.roots, "first"))

            expect([headerOf(zoomed), pathOf(zoomed)]).toEqual(["Flame · trace request · zoomed", "db.query"])
            expect([headerOf(evicted), pathOf(evicted), evicted.zoom]).toEqual([
              "Flame · all 500 traces · zoomed",
              "request / db.query",
              ["request", "db.query"],
            ])
          }),
      )

      it.effect("rows scroll to keep the selection on screen when the icicle is deeper than the pane", () =>
        Effect.gen(function* () {
          const actor = yield* startFlame(chain, 13)

          const deepest = yield* after(actor, presses(8, "BOX.CHILD"), ({ selected }) => selected.length === 8)
          const top = yield* after(actor, presses(8, "BOX.PARENT"), ({ selected }) => selected.length === 0)

          expect([rowTexts(deepest), rowTexts(top)]).toEqual([
            ["d4 · 10.0ms", "d5 · 10.0ms", "d6 · 10.0ms", "[d7 · 10.0ms]"],
            ["[all traces · 10.0ms]", "d0 · 10.0ms", "d1 · 10.0ms", "d2 · 10.0ms"],
          ])
        }),
      )

      it.effect(
        "while a span runs the clock ticks and its box grows, it stops once every span ends, and never ticks hidden",
        () =>
          Effect.gen(function* () {
            yield* TestClock.adjust("12 millis")
            yield* ingestAll([span({ spanId: "job", name: "job", status: startedAt(at(0)) })])

            const actor = yield* createEffectActor(flameMachine)

            const resized = (columns: number) =>
              after(
                actor,
                [{ type: "VIEWPORT.RESIZED", columns, rows: 10 }],
                (context) => context.body.columns === columns,
              )

            const reading = (context: FlameContext) => [
              actor.getSnapshot().value,
              millisOf(context.now),
              totalFigure(context),
            ]

            yield* after(actor, [], ({ tree }) => tree.roots.length > 0)
            yield* resized(40)
            yield* TestClock.adjust("1 second")

            const hidden = yield* resized(41).pipe(Effect.map(reading))

            const shown = yield* after(
              actor,
              [{ type: "PANE.SHOWN" }, { type: "BOX.CHILD" }],
              ({ selected, now }) => selected.length === 1 && millisOf(now) === 1012,
            ).pipe(Effect.map(reading))

            yield* TestClock.adjust("100 millis")

            const ticked = yield* after(actor, [], ({ now }) => millisOf(now) > 1012).pipe(Effect.map(reading))

            yield* ingestAll([span({ spanId: "job", name: "job", status: succeededBetween(at(0), at(1150)) })])

            const ended = yield* waitFor(actor, (snapshot) => snapshot.matches({ shown: "still" })).pipe(
              Effect.map(({ context }) => reading(context)),
            )

            yield* TestClock.adjust("1 second")

            const still = yield* resized(42).pipe(Effect.map(reading))

            expect([hidden, shown, ticked, ended, still]).toEqual([
              ["hidden", 12, ["total 12.0ms+"]],
              [{ shown: "ticking" }, 1012, ["total 1.01s+"]],
              [{ shown: "ticking" }, 1112, ["total 1.11s+"]],
              [{ shown: "still" }, 1112, ["total 1.15s"]],
              [{ shown: "still" }, 1112, ["total 1.15s"]],
            ])
          }),
      )

      it.effect(
        "the details keep their scroll for one path and scope through tree changes and hide and show, and start over for another",
        () =>
          Effect.gen(function* () {
            const actor = yield* startFlame([...request("first", 0), ...request("second", 20)])
            yield* after(
              actor,
              [{ type: "BOX.CHILD" }, ...Array.makeBy(3, () => ({ type: "DETAILS.SCROLL_DOWN" as const }))],
              scrolled(3),
            )
            yield* ingestAll(request("third", 40))
            yield* TestClock.adjust("100 millis")

            const changed = yield* after(actor, [], ({ tree }) => tree.roots.length === 3)

            const reshown = yield* after(actor, [{ type: "PANE.HIDDEN" }, { type: "PANE.SHOWN" }], () =>
              actor.getSnapshot().matches("shown"),
            )

            const moved = yield* after(actor, [{ type: "BOX.CHILD" }], ({ selected }) => selected.length === 2)

            yield* after(
              actor,
              [{ type: "BOX.PARENT" }, ...Array.makeBy(2, () => ({ type: "DETAILS.SCROLL_DOWN" as const }))],
              scrolled(2),
            )

            const rescoped = yield* after(actor, [{ type: "SCOPE.TOGGLE" }], ({ scope }) =>
              TraceScope.guards.Trace(scope),
            )

            expect([changed.detailsTop, reshown.detailsTop, moved.detailsTop, rescoped.detailsTop]).toEqual([
              3, 3, 0, 0,
            ])
          }),
      )
    })
  })
}
