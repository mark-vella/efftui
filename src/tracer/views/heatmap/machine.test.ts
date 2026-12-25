import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"

import { CommandRequest, CommandRequests, commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { spanStores } from "@efftui/testing/remote-session.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { reported, someParent, span, spanJson, startedAt, succeededBetween } from "@efftui/tracer/fixtures.ts"
import * as Details from "@efftui/ui/details.ts"
import { createEffectActor, send, waitFor } from "@xstate/effect"
import type { EffectActor } from "@xstate/effect"

import { heatmapMachine } from "./machine.ts"
import type { HeatmapEvent } from "./machine.ts"
import { heatmapPane } from "./pane.ts"

type HeatmapActor = EffectActor<typeof heatmapMachine>

const ms = (millis: number) => `${millis * 1_000_000}`

const requestParent = someParent(spanJson({ spanId: "request", name: "request" }))

const spans = [
  span({ spanId: "request", name: "db.query", status: succeededBetween(ms(0), ms(10)) }),
  span({ spanId: "hit-1", name: "cache.hit", status: succeededBetween(ms(0), ms(1)), parent: requestParent }),
  span({ spanId: "hit-2", name: "cache.hit", status: succeededBetween(ms(1), ms(2)), parent: requestParent }),
  span({ spanId: "hit-3", name: "cache.hit", status: succeededBetween(ms(9), ms(10)) }),
  span({ spanId: "render", name: "render", status: startedAt(ms(3)) }),
]

const ingestAll = SpanStore.use((store) =>
  Effect.forEach(spans, (message) => store.ingest(reported(message)), { concurrency: 1, discard: true }),
)

const footerOf = (actor: HeatmapActor) => heatmapPane(actor.getSnapshot().context).footer

const scopeOf = (actor: HeatmapActor) => heatmapPane(actor.getSnapshot().context).scope

const settle = Effect.fnUntraced(function* (actor: HeatmapActor, events: ReadonlyArray<HeatmapEvent>) {
  for (const event of events) {
    const before = actor.getSnapshot()

    yield* send(actor, event)
    yield* waitFor(actor, (snapshot) => snapshot !== before)
  }

  return footerOf(actor)
})

const copiedText = (request: CommandRequest) =>
  CommandRequest.match(request, {
    Copy: ({ selected }) => Option.flatMap(selected, ({ copy }) => Option.map(copy, ({ text }) => text)),
    Reveal: () => Option.none(),
    Export: () => Option.none(),
    SaveTheme: () => Option.none(),
    Failed: () => Option.none(),
  })

const press = (count: number, type: "CURSOR.LEFT" | "CURSOR.RIGHT" | "CURSOR.UP" | "CURSOR.DOWN") =>
  Array.makeBy(count, (): HeatmapEvent => ({ type }))

const showHeatmap = Effect.gen(function* () {
  yield* ingestAll

  const actor = yield* createEffectActor(heatmapMachine)

  yield* send(actor, { type: "PANE.SHOWN" })
  yield* send(actor, { type: "VIEWPORT.RESIZED", columns: 14, rows: 10 })
  yield* waitFor(actor, ({ context }) => context.tree.roots.length === 3 && context.body.columns === 14, {
    timeout: "3 seconds",
  })

  return actor
})

const ingest = (telemetry: ReadonlyArray<SpanTree.Telemetry>) =>
  SpanStore.use((store) =>
    Effect.forEach(telemetry, (message) => store.ingest(reported(message)), { concurrency: 1, discard: true }),
  )

const rootsReach = (actor: HeatmapActor, count: number) =>
  waitFor(actor, ({ context }) => context.tree.roots.length === count, { timeout: "3 seconds" })

const arrive = (telemetry: ReadonlyArray<SpanTree.Telemetry>, roots: number) => (actor: HeatmapActor) =>
  ingest(telemetry).pipe(Effect.andThen(rootsReach(actor, roots)))

for (const { where, layer } of spanStores) {
  describe(where, () => {
    const it = testEffect(Layer.mergeAll(layer, commandRequestsLayer))

    describe("heatmapMachine", () => {
      it.live("the cursor starts on the busiest cell, and the footer names its range, time and spans", () =>
        Effect.gen(function* () {
          const actor = yield* showHeatmap

          expect([heatmapPane(actor.getSnapshot().context).chart.length, footerOf(actor)]).toEqual([
            4,
            ["> 316µs and ≤ 1.00ms  ended 10.0ms to 7.50ms before the newest span  2 spans", "cache.hit 2"],
          ])
        }),
      )

      it.live("k and l move to slower and later cells and stop at the grid's last band and column", () =>
        Effect.gen(function* () {
          const actor = yield* showHeatmap
          const atTopRight = yield* settle(actor, [...press(4, "CURSOR.UP"), ...press(4, "CURSOR.RIGHT")])
          const oneLeft = yield* settle(actor, press(1, "CURSOR.LEFT"))

          expect([atTopRight, oneLeft]).toEqual([
            ["> 3.16ms and ≤ 10.0ms  ended with the newest span  1 span", "db.query 1"],
            ["> 3.16ms and ≤ 10.0ms  ended 2.50ms to 0ns before the newest span  0 spans", ""],
          ])
        }),
      )

      it.live("h and j stop at the grid's first column and fastest band, and g goes back to the busiest cell", () =>
        Effect.gen(function* () {
          const actor = yield* showHeatmap

          const atBottomLeft = yield* settle(actor, [
            ...press(4, "CURSOR.UP"),
            ...press(4, "CURSOR.RIGHT"),
            ...press(9, "CURSOR.LEFT"),
            ...press(4, "CURSOR.DOWN"),
          ])

          const oneRight = yield* settle(actor, press(1, "CURSOR.RIGHT"))
          const busiest = yield* settle(actor, [{ type: "CURSOR.BUSIEST" }])

          expect([atBottomLeft, oneRight, busiest]).toEqual([
            ["> 316µs and ≤ 1.00ms  ended 10.0ms to 7.50ms before the newest span  2 spans", "cache.hit 2"],
            ["> 316µs and ≤ 1.00ms  ended 7.50ms to 5.00ms before the newest span  0 spans", ""],
            ["> 316µs and ≤ 1.00ms  ended 10.0ms to 7.50ms before the newest span  2 spans", "cache.hit 2"],
          ])
        }),
      )

      it.live("n shows only the most frequent name, then the next, and the busiest cell follows the filter", () =>
        Effect.gen(function* () {
          const actor = yield* showHeatmap
          const allSpans = scopeOf(actor)
          const cacheHits = yield* settle(actor, [{ type: "FILTER.NEXT" }])
          const cacheLabel = scopeOf(actor)
          const queries = yield* settle(actor, [{ type: "FILTER.NEXT" }])

          expect([allSpans, cacheLabel, cacheHits, scopeOf(actor), queries]).toEqual([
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
          const actor = yield* showHeatmap
          const queries = yield* settle(actor, [{ type: "FILTER.PREVIOUS" }])
          const queriesLabel = scopeOf(actor)
          const cacheHits = yield* settle(actor, [{ type: "FILTER.PREVIOUS" }])

          expect([queriesLabel, queries, scopeOf(actor), cacheHits]).toEqual([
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
            const actor = yield* showHeatmap
            const moved = yield* settle(actor, press(1, "CURSOR.RIGHT"))

            const later = [
              span({ spanId: "late-1", name: "late", status: succeededBetween(ms(999), ms(1000)) }),
              span({ spanId: "late-2", name: "late", status: succeededBetween(ms(1009), ms(1010)) }),
              span({ spanId: "late-3", name: "late", status: succeededBetween(ms(1009), ms(1010)) }),
            ]

            yield* SpanStore.use((store) => store.reset)
            yield* SpanStore.use((store) =>
              Effect.forEach(later, (message) => store.ingest(reported(message)), { concurrency: 1, discard: true }),
            )
            yield* waitFor(
              actor,
              ({ context }) => context.tree.roots.length === 3 && context.tree.roots.includes("late-3"),
              {
                timeout: "3 seconds",
              },
            )

            expect([moved, footerOf(actor)]).toEqual([
              ["> 316µs and ≤ 1.00ms  ended 7.50ms to 5.00ms before the newest span  0 spans", ""],
              ["> 944µs and ≤ 1.00ms  ended with the newest span  2 spans", "late 2"],
            ])
          }),
      )

      it.live("n from a cell without the next name goes to that name's busiest cell", () =>
        Effect.gen(function* () {
          const actor = yield* showHeatmap
          const onTheQuery = yield* settle(actor, [...press(4, "CURSOR.UP"), ...press(4, "CURSOR.RIGHT")])
          const cacheHits = yield* settle(actor, [{ type: "FILTER.NEXT" }])

          expect([onTheQuery, cacheHits]).toEqual([
            ["> 3.16ms and ≤ 10.0ms  ended with the newest span  1 span", "db.query 1"],
            ["> 316µs and ≤ 1.00ms  ended 10.0ms to 7.50ms before the newest span  2 spans", "cache.hit 2"],
          ])
        }),
      )

      it.live("a cursor moved to an empty cell stays there while new spans arrive elsewhere", () =>
        Effect.gen(function* () {
          const actor = yield* showHeatmap
          const empty = yield* settle(actor, press(1, "CURSOR.RIGHT"))

          yield* SpanStore.use((store) =>
            store.ingest(
              reported(span({ spanId: "hit-4", name: "cache.hit", status: succeededBetween(ms(0), ms(1)) })),
            ),
          )
          yield* waitFor(actor, ({ context }) => context.tree.roots.includes("hit-4"), { timeout: "3 seconds" })

          expect([empty, footerOf(actor)]).toEqual([
            ["> 316µs and ≤ 1.00ms  ended 7.50ms to 5.00ms before the newest span  0 spans", ""],
            ["> 316µs and ≤ 1.00ms  ended 7.50ms to 5.00ms before the newest span  0 spans", ""],
          ])
        }),
      )

      it.live("once the spans of the cursor's cell leave the store, the cursor goes back to the busiest cell", () =>
        Effect.gen(function* () {
          const actor = yield* showHeatmap
          const onTheQuery = yield* settle(actor, [...press(4, "CURSOR.UP"), ...press(4, "CURSOR.RIGHT")])

          const sameWindow = [
            succeededBetween(ms(0), ms(1)),
            succeededBetween(ms(9), ms(10)),
            succeededBetween(ms(1), ms(6)),
          ]

          const newer = Array.makeBy(SpanTree.maxRetainedRoots, (index) =>
            span({ spanId: `newer-${index}`, name: "newer", status: Array.getUnsafe(sameWindow, index % 3) }),
          )

          yield* SpanStore.use((store) =>
            Effect.forEach(newer, (message) => store.ingest(reported(message)), { concurrency: 1, discard: true }),
          )
          yield* waitFor(
            actor,
            ({ context }) => context.tree.roots.includes(`newer-${SpanTree.maxRetainedRoots - 1}`),
            {
              timeout: "3 seconds",
            },
          )

          expect([onTheQuery, footerOf(actor)]).toEqual([
            ["> 3.16ms and ≤ 10.0ms  ended with the newest span  1 span", "db.query 1"],
            ["> 316µs and ≤ 1.00ms  ended with the newest span  167 spans", "newer 167"],
          ])
        }),
      )

      it.live("y on a span that ended past the last date leaves the heatmap running, and the cursor still moves", () =>
        Effect.gen(function* () {
          const farFuture = 10n ** 25n

          const far = span({
            spanId: "far",
            name: "far.future",
            status: succeededBetween(`${farFuture - 1_000_000n}`, `${farFuture}`),
          })

          yield* SpanStore.use((store) => store.ingest(reported(far)))

          const actor = yield* createEffectActor(heatmapMachine)

          yield* send(actor, { type: "PANE.SHOWN" })
          yield* send(actor, { type: "VIEWPORT.RESIZED", columns: 14, rows: 10 })
          yield* waitFor(actor, ({ context }) => context.tree.roots.length === 1 && context.body.columns === 14, {
            timeout: "3 seconds",
          })

          const before = footerOf(actor)

          yield* send(actor, { type: "VALUE.COPY" })

          const copied = yield* CommandRequests.use((requests) => requests.next).pipe(Effect.timeoutOption("1 second"))
          const status = actor.getSnapshot().status
          const oneLeft = yield* settle(actor, press(1, "CURSOR.LEFT"))

          expect([before, Option.flatMap(copied, copiedText), status, oneLeft]).toEqual([
            ["> 944µs and ≤ 1.00ms  ended with the newest span  1 span", "far.future 1"],
            Option.some("> 944µs and ≤ 1.00ms, ended with the newest span, 1 span: far.future 1"),
            "active",
            ["> 944µs and ≤ 1.00ms  ended 10ns to 0ns before the newest span  0 spans", ""],
          ])
        }),
      )

      it.live("while hidden it does not read the store, and once shown it draws the store's spans", () =>
        Effect.gen(function* () {
          yield* ingestAll

          const actor = yield* createEffectActor(heatmapMachine)

          yield* send(actor, { type: "VIEWPORT.RESIZED", columns: 14, rows: 10 })
          yield* showHeatmap

          const hidden = heatmapPane(actor.getSnapshot().context).chart.length

          yield* send(actor, { type: "PANE.SHOWN" })

          const shown = yield* waitFor(actor, ({ context }) => heatmapPane(context).chart.length > 0, {
            timeout: "3 seconds",
          })

          expect([hidden, heatmapPane(shown.context).chart.length]).toEqual([0, 4])
        }),
      )
    })

    const endingAt = (name: string, count: number, end: number) =>
      Array.makeBy(count, (index) =>
        span({ spanId: `${name}-${end}-${index}`, name, status: succeededBetween(ms(end - 1), ms(end)) }),
      )

    const whileHidden = Effect.fnUntraced(function* (
      actor: HeatmapActor,
      change: Effect.Effect<unknown, never, SpanStore>,
    ) {
      yield* send(actor, { type: "PANE.HIDDEN" })
      yield* waitFor(actor, (snapshot) => snapshot.matches("hidden"))
      yield* change
      yield* send(actor, { type: "PANE.SHOWN" })
    })

    const laterInterval = endingAt("beta", 4, 100)

    const sameInterval = [span({ spanId: "alpha-again", name: "alpha", status: succeededBetween(ms(0), ms(1)) })]

    const arriveWhileHidden = (telemetry: ReadonlyArray<SpanTree.Telemetry>, roots: number) => (actor: HeatmapActor) =>
      whileHidden(actor, ingest(telemetry)).pipe(Effect.andThen(rootsReach(actor, roots)))

    const scrollCases = [
      {
        change: "h moves the cursor to the earlier cell",
        subject: "changes",
        apply: (actor: HeatmapActor) => settle(actor, press(1, "CURSOR.LEFT")),
        shows: [
          Details.title("> 944µs and ≤ 1.00ms · 0 spans"),
          Details.text("ended 10ns to 0ns before the newest span", "muted"),
        ],
      },
      {
        change: "n counts one name in the same cell",
        subject: "changes",
        apply: (actor: HeatmapActor) => settle(actor, [{ type: "FILTER.NEXT" }]),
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

    describe("heatmapMachine details", () => {
      for (const { change, subject, apply, shows } of scrollCases) {
        it.live(
          `scrolled details ${subject === "changes" ? "start from the top" : "stay scrolled"} when ${change}`,
          () =>
            Effect.gen(function* () {
              yield* ingest([...endingAt("alpha", 2, 1), ...endingAt("omega", 1, 1)])

              const actor = yield* createEffectActor(heatmapMachine)

              yield* send(actor, { type: "PANE.SHOWN" })
              yield* send(actor, { type: "VIEWPORT.RESIZED", columns: 80, rows: 20 })
              yield* rootsReach(actor, 3)
              yield* send(actor, { type: "DETAILS.SCROLL_DOWN" })
              yield* send(actor, { type: "DETAILS.SCROLL_DOWN" })
              yield* waitFor(actor, ({ context }) => heatmapPane(context).detailsTop === 2)
              yield* apply(actor)

              const pane = heatmapPane(actor.getSnapshot().context)

              expect([Array.take(pane.details.full, 2), pane.detailsTop]).toEqual([
                shows,
                subject === "changes" ? 0 : 2,
              ])
            }),
        )
      }
    })
  })
}
