import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as TestHost from "effect/ui/testing/TestHost"

import type { Viewport } from "@efftui/app/scroll.ts"
import * as CommandRequests from "@efftui/commands/CommandRequests.ts"
import type { CommandId } from "@efftui/keymap/keybind.ts"
import * as TestComponent from "@efftui/testing/component.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { spanStores } from "@efftui/testing/remote-session.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import * as Fixtures from "@efftui/tracer/fixtures.ts"
import * as Details from "@efftui/ui/details.ts"

import { HeatmapMessage, HeatmapPane } from "./HeatmapPane.ts"
import { heatmapPane } from "./pane.ts"

const ms = (millis: number) => `${millis * 1_000_000}`

const requestParent = Fixtures.someParent(Fixtures.spanJson({ spanId: "request", name: "request" }))

const spans = [
  Fixtures.span({ spanId: "request", name: "db.query", status: Fixtures.succeededBetween(ms(0), ms(10)) }),
  Fixtures.span({
    spanId: "hit-1",
    name: "cache.hit",
    status: Fixtures.succeededBetween(ms(0), ms(1)),
    parent: requestParent,
  }),
  Fixtures.span({
    spanId: "hit-2",
    name: "cache.hit",
    status: Fixtures.succeededBetween(ms(1), ms(2)),
    parent: requestParent,
  }),
  Fixtures.span({ spanId: "hit-3", name: "cache.hit", status: Fixtures.succeededBetween(ms(9), ms(10)) }),
  Fixtures.span({ spanId: "render", name: "render", status: Fixtures.startedAt(ms(3)) }),
]

const ingest = (telemetry: ReadonlyArray<SpanTree.Telemetry>) =>
  SpanStore.use((store) =>
    Effect.forEach(telemetry, (message) => store.ingest(Fixtures.reported(message)), { concurrency: 1, discard: true }),
  )

const mountPane = (active: boolean) => TestHost.mount(HeatmapPane, { focus: "main", active })

type MountedPane = Effect.Success<ReturnType<typeof mountPane>>

const setActive = (pane: MountedPane, active: boolean) =>
  Effect.sync(() => pane.setProps({ focus: "main", active })).pipe(
    Effect.andThen(TestComponent.reach(pane, () => true)),
  )

const resize = (pane: MountedPane, body: Viewport) =>
  Effect.sync(() => pane.send(HeatmapMessage.ResizedBody({ body }))).pipe(
    Effect.andThen(TestComponent.reach(pane, (state) => state.body.columns === body.columns)),
  )

const rootsReach = (pane: MountedPane, count: number) =>
  TestComponent.reach(pane, (state) => state.tree.roots.length === count)

const holdsRoot = (pane: MountedPane, rootId: string) =>
  TestComponent.reach(pane, (state) => state.tree.roots.includes(rootId))

const drawn = (pane: MountedPane) => heatmapPane(TestComponent.modelOf(pane))

const footerOf = (pane: MountedPane) => drawn(pane).footer

const scopeOf = (pane: MountedPane) => drawn(pane).scope

/** Presses the keys of `commands`, and reads the footer once the pane has handled them. */
const settle = (pane: MountedPane, commands: ReadonlyArray<CommandId>) =>
  TestComponent.press(...commands).pipe(
    Effect.andThen(TestComponent.reach(pane, () => true)),
    Effect.map(() => footerOf(pane)),
  )

const copiedText = (request: CommandRequests.CommandRequest) =>
  CommandRequests.CommandRequest.match(request, {
    Copy: (state) =>
      Option.flatMap(state.selected, (selection) => Option.map(selection.copy, (copyable) => copyable.text)),
    Reveal: () => Option.none(),
    Export: () => Option.none(),
    SaveTheme: () => Option.none(),
    Failed: () => Option.none(),
  })

const presses = (count: number, command: CommandId) => Array.makeBy(count, () => command)

const showSpans = Effect.fnUntraced(function* (
  telemetry: ReadonlyArray<SpanTree.Telemetry>,
  roots: number,
  body: Viewport = { columns: 14, rows: 10 },
) {
  yield* ingest(telemetry)

  const pane = yield* mountPane(true)

  yield* resize(pane, body)
  yield* rootsReach(pane, roots)

  return pane
})

const showHeatmap = showSpans(spans, 3)

const arrive = (telemetry: ReadonlyArray<SpanTree.Telemetry>, roots: number) => (pane: MountedPane) =>
  ingest(telemetry).pipe(Effect.andThen(rootsReach(pane, roots)))

const endingAt = (name: string, count: number, end: number) =>
  Array.makeBy(count, (index) =>
    Fixtures.span({ spanId: `${name}-${end}-${index}`, name, status: Fixtures.succeededBetween(ms(end - 1), ms(end)) }),
  )

const laterInterval = endingAt("beta", 4, 100)

const sameInterval = [
  Fixtures.span({ spanId: "alpha-again", name: "alpha", status: Fixtures.succeededBetween(ms(0), ms(1)) }),
]

const arriveWhileHidden = (telemetry: ReadonlyArray<SpanTree.Telemetry>, roots: number) => (pane: MountedPane) =>
  setActive(pane, false).pipe(
    Effect.andThen(ingest(telemetry)),
    Effect.andThen(setActive(pane, true)),
    Effect.andThen(rootsReach(pane, roots)),
  )

const scrollCases = [
  {
    change: "h moves the cursor to the earlier cell",
    subject: "changes",
    apply: (pane: MountedPane) => settle(pane, presses(1, "heatmap.left")),
    shows: [
      Details.title("> 944µs and ≤ 1.00ms · 0 spans"),
      Details.text("ended 10ns to 0ns before the newest span", "muted"),
    ],
  },
  {
    change: "n counts one name in the same cell",
    subject: "changes",
    apply: (pane: MountedPane) => settle(pane, ["heatmap.filter"]),
    shows: [Details.title("> 944µs and ≤ 1.00ms · 2 spans"), Details.text("ended with the newest span", "muted")],
  },
  {
    change: "a later interval becomes the busiest cell at the same place in the grid",
    subject: "changes",
    apply: arrive(laterInterval, 7),
    shows: [
      Details.title("> 944µs and ≤ 1.00ms · 4 spans"),
      Details.text("ended 1.00ms to 0ns before the newest span", "muted"),
    ],
  },
  {
    change: "another span ends in the selected interval",
    subject: "stays",
    apply: arrive(sameInterval, 4),
    shows: [Details.title("> 944µs and ≤ 1.00ms · 4 spans"), Details.text("ended with the newest span", "muted")],
  },
  {
    change: "a later interval becomes the busiest cell while the pane is hidden",
    subject: "changes",
    apply: arriveWhileHidden(laterInterval, 7),
    shows: [
      Details.title("> 944µs and ≤ 1.00ms · 4 spans"),
      Details.text("ended 1.00ms to 0ns before the newest span", "muted"),
    ],
  },
  {
    change: "another span ends in the selected interval while the pane is hidden",
    subject: "stays",
    apply: arriveWhileHidden(sameInterval, 4),
    shows: [Details.title("> 944µs and ≤ 1.00ms · 4 spans"), Details.text("ended with the newest span", "muted")],
  },
]

for (const { where, layer } of spanStores) {
  describe(where, () => {
    const it = testEffect(
      Layer.mergeAll(layer, CommandRequests.commandRequestsLayer).pipe(Layer.provideMerge(TestComponent.componentHost)),
    )

    describe("heatmap pane", () => {
      it.live("the cursor starts on the busiest cell, and the footer names its range, time and spans", () =>
        Effect.gen(function* () {
          const pane = yield* showHeatmap

          expect([drawn(pane).chart.length, footerOf(pane)]).toEqual([
            4,
            ["> 316µs and ≤ 1.00ms  ended 10.0ms to 7.50ms before the newest span  2 spans", "cache.hit 2"],
          ])
        }),
      )

      it.live("k and l move to slower and later cells and stop at the grid's last band and column", () =>
        Effect.gen(function* () {
          const pane = yield* showHeatmap
          const atTopRight = yield* settle(pane, [...presses(4, "heatmap.up"), ...presses(4, "heatmap.right")])
          const oneLeft = yield* settle(pane, presses(1, "heatmap.left"))

          expect([atTopRight, oneLeft]).toEqual([
            ["> 3.16ms and ≤ 10.0ms  ended with the newest span  1 span", "db.query 1"],
            ["> 3.16ms and ≤ 10.0ms  ended 2.50ms to 0ns before the newest span  0 spans", ""],
          ])
        }),
      )

      it.live("h and j stop at the grid's first column and fastest band, and g goes back to the busiest cell", () =>
        Effect.gen(function* () {
          const pane = yield* showHeatmap

          const atBottomLeft = yield* settle(pane, [
            ...presses(4, "heatmap.up"),
            ...presses(4, "heatmap.right"),
            ...presses(9, "heatmap.left"),
            ...presses(4, "heatmap.down"),
          ])

          const oneRight = yield* settle(pane, presses(1, "heatmap.right"))
          const busiest = yield* settle(pane, ["heatmap.busiest"])

          expect([atBottomLeft, oneRight, busiest]).toEqual([
            ["> 316µs and ≤ 1.00ms  ended 10.0ms to 7.50ms before the newest span  2 spans", "cache.hit 2"],
            ["> 316µs and ≤ 1.00ms  ended 7.50ms to 5.00ms before the newest span  0 spans", ""],
            ["> 316µs and ≤ 1.00ms  ended 10.0ms to 7.50ms before the newest span  2 spans", "cache.hit 2"],
          ])
        }),
      )

      it.live("n shows only the most frequent name, then the next, and the busiest cell follows the filter", () =>
        Effect.gen(function* () {
          const pane = yield* showHeatmap
          const allSpans = scopeOf(pane)
          const cacheHits = yield* settle(pane, ["heatmap.filter"])
          const cacheLabel = scopeOf(pane)
          const queries = yield* settle(pane, ["heatmap.filter"])

          expect([allSpans, cacheLabel, cacheHits, scopeOf(pane), queries]).toEqual([
            "all spans · 4 ended spans",
            "only cache.hit · 3 of 4 ended spans",
            ["> 316µs and ≤ 1.00ms  ended 10.0ms to 7.50ms before the newest span  2 spans", "cache.hit 2"],
            "only db.query · 1 of 4 ended spans",
            ["> 3.16ms and ≤ 10.0ms  ended with the newest span  1 span", "db.query 1"],
          ])
        }),
      )

      it.live("shift+n steps back from all spans to the least frequent name", () =>
        Effect.gen(function* () {
          const pane = yield* showHeatmap
          const queries = yield* settle(pane, ["heatmap.filter-back"])
          const queriesLabel = scopeOf(pane)
          const cacheHits = yield* settle(pane, ["heatmap.filter-back"])

          expect([queriesLabel, queries, scopeOf(pane), cacheHits]).toEqual([
            "only db.query · 1 of 4 ended spans",
            ["> 3.16ms and ≤ 10.0ms  ended with the newest span  1 span", "db.query 1"],
            "only cache.hit · 3 of 4 ended spans",
            ["> 316µs and ≤ 1.00ms  ended 10.0ms to 7.50ms before the newest span  2 spans", "cache.hit 2"],
          ])
        }),
      )

      it.live(
        "once r clears the spans, a cursor that was moved goes back to the busiest cell of the spans that come next",
        () =>
          Effect.gen(function* () {
            const pane = yield* showHeatmap
            const moved = yield* settle(pane, presses(1, "heatmap.right"))

            const later = [
              Fixtures.span({ spanId: "late-1", name: "late", status: Fixtures.succeededBetween(ms(999), ms(1000)) }),
              Fixtures.span({ spanId: "late-2", name: "late", status: Fixtures.succeededBetween(ms(1009), ms(1010)) }),
              Fixtures.span({ spanId: "late-3", name: "late", status: Fixtures.succeededBetween(ms(1009), ms(1010)) }),
            ]

            yield* SpanStore.use((store) => store.reset)
            yield* ingest(later)
            yield* TestComponent.reach(
              pane,
              (state) => state.tree.roots.length === 3 && state.tree.roots.includes("late-3"),
            )

            expect([moved, footerOf(pane)]).toEqual([
              ["> 316µs and ≤ 1.00ms  ended 7.50ms to 5.00ms before the newest span  0 spans", ""],
              ["> 944µs and ≤ 1.00ms  ended with the newest span  2 spans", "late 2"],
            ])
          }),
      )

      it.live("n from a cell without the next name goes to that name's busiest cell", () =>
        Effect.gen(function* () {
          const pane = yield* showHeatmap
          const onTheQuery = yield* settle(pane, [...presses(4, "heatmap.up"), ...presses(4, "heatmap.right")])
          const cacheHits = yield* settle(pane, ["heatmap.filter"])

          expect([onTheQuery, cacheHits]).toEqual([
            ["> 3.16ms and ≤ 10.0ms  ended with the newest span  1 span", "db.query 1"],
            ["> 316µs and ≤ 1.00ms  ended 10.0ms to 7.50ms before the newest span  2 spans", "cache.hit 2"],
          ])
        }),
      )

      it.live("a cursor moved to an empty cell stays there while new spans arrive elsewhere", () =>
        Effect.gen(function* () {
          const pane = yield* showHeatmap
          const empty = yield* settle(pane, presses(1, "heatmap.right"))

          yield* ingest([
            Fixtures.span({ spanId: "hit-4", name: "cache.hit", status: Fixtures.succeededBetween(ms(0), ms(1)) }),
          ])
          yield* holdsRoot(pane, "hit-4")

          expect([empty, footerOf(pane)]).toEqual([
            ["> 316µs and ≤ 1.00ms  ended 7.50ms to 5.00ms before the newest span  0 spans", ""],
            ["> 316µs and ≤ 1.00ms  ended 7.50ms to 5.00ms before the newest span  0 spans", ""],
          ])
        }),
      )

      it.live("once the spans of the cursor's cell leave the store, the cursor goes back to the busiest cell", () =>
        Effect.gen(function* () {
          const pane = yield* showHeatmap
          const onTheQuery = yield* settle(pane, [...presses(4, "heatmap.up"), ...presses(4, "heatmap.right")])

          const sameWindow = [
            Fixtures.succeededBetween(ms(0), ms(1)),
            Fixtures.succeededBetween(ms(9), ms(10)),
            Fixtures.succeededBetween(ms(1), ms(6)),
          ]

          const newer = Array.makeBy(SpanTree.maxRetainedRoots, (index) =>
            Fixtures.span({ spanId: `newer-${index}`, name: "newer", status: Array.getUnsafe(sameWindow, index % 3) }),
          )

          yield* ingest(newer)
          yield* holdsRoot(pane, `newer-${SpanTree.maxRetainedRoots - 1}`)

          expect([onTheQuery, footerOf(pane)]).toEqual([
            ["> 3.16ms and ≤ 10.0ms  ended with the newest span  1 span", "db.query 1"],
            ["> 316µs and ≤ 1.00ms  ended with the newest span  167 spans", "newer 167"],
          ])
        }),
      )

      it.live("y on a span that ended past the last date leaves the heatmap running, and the cursor still moves", () =>
        Effect.gen(function* () {
          const farFuture = 10n ** 25n

          const far = Fixtures.span({
            spanId: "far",
            name: "far.future",
            status: Fixtures.succeededBetween(`${farFuture - 1_000_000n}`, `${farFuture}`),
          })

          const pane = yield* showSpans([far], 1)
          const before = footerOf(pane)

          yield* settle(pane, ["selection.copy"])

          const maybeCopied = yield* CommandRequests.CommandRequests.use((requests) => requests.next).pipe(
            Effect.timeoutOption("1 second"),
          )

          const oneLeft = yield* settle(pane, presses(1, "heatmap.left"))

          expect([before, Option.flatMap(maybeCopied, copiedText), oneLeft]).toEqual([
            ["> 944µs and ≤ 1.00ms  ended with the newest span  1 span", "far.future 1"],
            Option.some("> 944µs and ≤ 1.00ms, ended with the newest span, 1 span: far.future 1"),
            ["> 944µs and ≤ 1.00ms  ended 10ns to 0ns before the newest span  0 spans", ""],
          ])
        }),
      )

      it.live(
        "while hidden it does not read the store, once shown it draws the store's spans, and hidden again it stops",
        () =>
          Effect.gen(function* () {
            const pane = yield* mountPane(false)

            yield* resize(pane, { columns: 14, rows: 10 })

            // Another heatmap, always shown, says when the store's trees have arrived.
            const shownThroughout = yield* showHeatmap
            const hidden = drawn(pane).chart.length

            yield* setActive(pane, true)
            yield* TestComponent.reach(pane, (state) => heatmapPane(state).chart.length > 0)

            const shown = drawn(pane).chart.length

            yield* setActive(pane, false)
            yield* ingest([
              Fixtures.span({ spanId: "hit-4", name: "cache.hit", status: Fixtures.succeededBetween(ms(0), ms(1)) }),
            ])
            yield* holdsRoot(shownThroughout, "hit-4")

            const hiddenAgain = scopeOf(pane)

            yield* setActive(pane, true)
            yield* holdsRoot(pane, "hit-4")

            expect([hidden, shown, hiddenAgain, scopeOf(pane)]).toEqual([
              0,
              4,
              "all spans · 4 ended spans",
              "all spans · 5 ended spans",
            ])
          }),
      )
    })

    describe("heatmap pane details", () => {
      for (const { change, subject, apply, shows } of scrollCases) {
        it.live(
          `scrolled details ${subject === "changes" ? "start from the top" : "stay scrolled"} when ${change}`,
          () =>
            Effect.gen(function* () {
              const pane = yield* showSpans([...endingAt("alpha", 2, 1), ...endingAt("omega", 1, 1)], 3, {
                columns: 80,
                rows: 20,
              })

              yield* TestComponent.press("details.down", "details.down")
              yield* TestComponent.reach(pane, (state) => heatmapPane(state).detailsTop === 2)
              yield* apply(pane)

              const { details, detailsTop } = drawn(pane)

              expect([Array.take(details.full, 2), detailsTop]).toEqual([shows, subject === "changes" ? 0 : 2])
            }),
        )
      }
    })
  })
}
