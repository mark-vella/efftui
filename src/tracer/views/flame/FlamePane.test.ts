import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as String from "effect/String"
import * as TestClock from "effect/testing/TestClock"
import * as TestHost from "effect/ui/testing/TestHost"

import type { Viewport } from "@efftui/app/scroll.ts"
import { commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import type { CommandId } from "@efftui/keymap/keybind.ts"
import * as TestComponent from "@efftui/testing/component.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { SpanFeed, spanStores } from "@efftui/testing/remote-session.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { TraceScope } from "@efftui/tracer/TraceScope.ts"
import * as Fixtures from "@efftui/tracer/fixtures.ts"
import * as Details from "@efftui/ui/details.ts"

import { FlameMessage, FlamePane } from "./FlamePane.ts"
import { flamePane } from "./pane.ts"
import type { FlameState } from "./state.ts"
import * as State from "./state.ts"

const at = (millis: number) => `${BigInt(millis) * 1_000_000n}`

const millisOf = (nanos: bigint) => Number(nanos) / 1_000_000

const ingestAll = (messages: ReadonlyArray<SpanTree.Telemetry>) =>
  SpanFeed.use((feed) => feed.ingestAll(Array.map(messages, (message) => Fixtures.reported(message))))

const request = (rootId: string, start: number) => [
  Fixtures.span({ spanId: rootId, name: "request", status: Fixtures.succeededBetween(at(start), at(start + 10)) }),
  Fixtures.span({
    spanId: `${rootId}-query`,
    name: "db.query",
    status: Fixtures.succeededBetween(at(start + 2), at(start + 6)),
    parent: Fixtures.someParent(Fixtures.spanJson({ spanId: rootId, name: "request" })),
  }),
]

const laterRequests = Array.flatMap(Array.range(1, SpanTree.maxRetainedRoots), (index) => request(`later-${index}`, 20))

const chain = Array.map(Array.range(0, 7), (depth) =>
  Fixtures.span({
    spanId: `d${depth}`,
    name: `d${depth}`,
    status: Fixtures.succeededBetween(at(0), at(10)),
    parent:
      depth === 0
        ? Fixtures.noParent
        : Fixtures.someParent(Fixtures.spanJson({ spanId: `d${depth - 1}`, name: `d${depth - 1}` })),
  }),
)

const mountPane = (active: boolean) =>
  TestHost.mount(FlamePane, { focus: "main", active, waterfallTrace: Option.none() })

type MountedPane = Effect.Success<ReturnType<typeof mountPane>>

const setActive = (pane: MountedPane, active: boolean) =>
  Effect.sync(() => pane.setProps({ focus: "main", active, waterfallTrace: Option.none() }))

const after = (pane: MountedPane, commands: ReadonlyArray<CommandId>, settled: (state: FlameState) => boolean) =>
  TestComponent.press(...commands).pipe(Effect.andThen(TestComponent.reach(pane, settled)))

const presses = (count: number, command: CommandId) => Array.makeBy(count, () => command)

const resize = (pane: MountedPane, body: Viewport) =>
  Effect.sync(() => pane.send(FlameMessage.ResizedBody({ body }))).pipe(
    Effect.andThen(TestComponent.reach(pane, (state) => state.body.columns === body.columns)),
  )

const startFlame = Effect.fnUntraced(function* (messages: ReadonlyArray<SpanTree.Telemetry>, rows = 10) {
  yield* TestClock.adjust("12 millis")
  yield* ingestAll(messages)

  const pane = yield* mountPane(true)

  yield* resize(pane, { columns: 40, rows })
  yield* after(pane, [], (state) => state.tree.roots.length > 0)

  return pane
})

const headerOf = (state: FlameState): string => flamePane(state).title

const lineText = (state: FlameState, index: number) =>
  Option.match(Array.get(flamePane(state).details.full, index), {
    onNone: () => "",
    onSome: Details.DetailLine.$match({
      Title: (line) => line.text,
      Heading: (line) => line.text,
      Text: (line) => line.text,
      Fact: (line) => `${line.label}: ${line.value}`,
      Hint: (line) => line.text,
      Blank: () => "",
    }),
  })

const pathOf = (state: FlameState): string => lineText(state, 0)

const rowTexts = (state: FlameState) =>
  Array.map(flamePane(state).rows, (row) =>
    Function.pipe(
      row.runs,
      Array.map((run) => (run.fill === "selected" ? `[${run.text.trimEnd()}]` : run.text)),
      Array.join(""),
      String.trimEnd,
    ),
  )

const totalFigure = (state: FlameState): ReadonlyArray<string> =>
  Array.filter(lineText(state, 1).split(" · "), (part) => part.startsWith("total"))

const reading = (state: FlameState) => [millisOf(state.now), totalFigure(state)]

const scrolled = (top: number) => (state: FlameState) => state.detailsTop === top

for (const { where, layer } of spanStores) {
  describe(where, () => {
    const it = testEffect(
      Layer.mergeAll(layer, commandRequestsLayer).pipe(Layer.provideMerge(TestComponent.componentHost)),
    )

    describe("flame pane", () => {
      it.effect(
        "when the trace t shows leaves the store, every trace shows, with the selection and zoom on their name paths",
        () =>
          Effect.gen(function* () {
            const pane = yield* startFlame(request("first", 0))

            const zoomed = yield* after(
              pane,
              ["flame.scope", "flame.child", "flame.zoom"],
              (state) => state.zoom.length === 1,
            )

            yield* ingestAll(laterRequests)
            yield* TestClock.adjust("100 millis")

            const evicted = yield* after(pane, [], (state) => !Array.contains(state.tree.roots, "first"))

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
          const pane = yield* startFlame(chain, 13)

          const deepest = yield* after(pane, presses(8, "flame.child"), (state) => state.selected.length === 8)
          const top = yield* after(pane, presses(8, "flame.parent"), (state) => state.selected.length === 0)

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
            yield* ingestAll([Fixtures.span({ spanId: "job", name: "job", status: Fixtures.startedAt(at(0)) })])

            const pane = yield* mountPane(false)

            yield* after(pane, [], (state) => state.tree.roots.length > 0)
            yield* resize(pane, { columns: 40, rows: 10 })
            yield* TestClock.adjust("1 second")

            const hidden = yield* resize(pane, { columns: 41, rows: 10 }).pipe(Effect.map(reading))

            yield* setActive(pane, true)

            const shown = yield* after(
              pane,
              ["flame.child"],
              (state) => state.selected.length === 1 && millisOf(state.now) === 1012,
            ).pipe(Effect.map(reading))

            yield* TestClock.adjust("100 millis")

            const ticked = yield* after(pane, [], (state) => millisOf(state.now) > 1012).pipe(Effect.map(reading))

            yield* setActive(pane, false)
            yield* after(pane, [], () => true)
            yield* TestClock.adjust("1 second")

            const hiddenAgain = yield* resize(pane, { columns: 43, rows: 10 }).pipe(Effect.map(reading))

            yield* setActive(pane, true)
            yield* after(pane, [], (state) => millisOf(state.now) === 2112)
            yield* ingestAll([
              Fixtures.span({ spanId: "job", name: "job", status: Fixtures.succeededBetween(at(0), at(1150)) }),
            ])

            const ended = yield* after(pane, [], (state) => !State.isLive(state)).pipe(Effect.map(reading))

            yield* TestClock.adjust("1 second")

            const still = yield* resize(pane, { columns: 42, rows: 10 }).pipe(Effect.map(reading))

            expect([hidden, shown, ticked, hiddenAgain, ended, still]).toEqual([
              [12, ["total 12.0ms+"]],
              [1012, ["total 1.01s+"]],
              [1112, ["total 1.11s+"]],
              [1112, ["total 1.11s+"]],
              [2112, ["total 1.15s"]],
              [2112, ["total 1.15s"]],
            ])
          }),
      )

      it.effect(
        "the details keep their scroll for one path and scope through tree changes and hide and show, and start over for another",
        () =>
          Effect.gen(function* () {
            const pane = yield* startFlame([...request("first", 0), ...request("second", 20)])
            yield* after(pane, ["flame.child", ...presses(3, "details.down")], scrolled(3))
            yield* ingestAll(request("third", 40))
            yield* TestClock.adjust("100 millis")

            const changed = yield* after(pane, [], (state) => state.tree.roots.length === 3)

            yield* setActive(pane, false)
            yield* setActive(pane, true)

            const reshown = yield* after(pane, [], () => true)

            const moved = yield* after(pane, ["flame.child"], (state) => state.selected.length === 2)

            yield* after(pane, ["flame.parent", ...presses(2, "details.down")], scrolled(2))

            const rescoped = yield* after(pane, ["flame.scope"], (state) => TraceScope.guards.Trace(state.scope))

            expect([changed.detailsTop, reshown.detailsTop, moved.detailsTop, rescoped.detailsTop]).toEqual([
              3, 3, 0, 0,
            ])
          }),
      )
    })
  })
}
