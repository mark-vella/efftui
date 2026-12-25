import { describe, expect } from "bun:test"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { spanStores } from "@efftui/testing/remote-session.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import { reported, span, succeededBetween } from "@efftui/tracer/fixtures.ts"
import * as Details from "@efftui/ui/details.ts"
import { createEffectActor, send, waitFor } from "@xstate/effect"

import { operationsMachine } from "./machine.ts"
import type { OperationsContext } from "./machine.ts"
import { operationsPane } from "./pane.ts"

const spans = [
  span({ spanId: "slow", name: "slow", status: succeededBetween("0", "9000000") }),
  span({ spanId: "fast", traceId: "trace-2", name: "fast", status: succeededBetween("0", "1000000") }),
]

const showOperations = Effect.gen(function* () {
  yield* SpanStore.use((store) =>
    Effect.forEach(spans, (message) => store.ingest(reported(message)), { concurrency: 1, discard: true }),
  )

  const actor = yield* createEffectActor(operationsMachine)

  yield* send(actor, { type: "PANE.SHOWN" })
  yield* send(actor, { type: "VIEWPORT.RESIZED", columns: 80, rows: 19 })
  yield* waitFor(actor, ({ context }) => operationsPane(context).window.total === 2, { timeout: "3 seconds" })

  return actor
})

const selectedFacts = (context: OperationsContext) => {
  const pane = operationsPane(context)

  return { selected: pane.details.full[0], cursor: pane.cursor, detailsTop: pane.detailsTop }
}

type OperationsActor = Effect.Success<typeof showOperations>

const longestArrives = Effect.fnUntraced(function* (actor: OperationsActor) {
  yield* SpanStore.use((store) =>
    store.ingest(
      reported(span({ spanId: "aaa", traceId: "trace-3", name: "aaa", status: succeededBetween("0", "20000000") })),
    ),
  )
  yield* waitFor(actor, (snapshot) => operationsPane(snapshot.context).window.total === 3, { timeout: "3 seconds" })
})

const longestArrivesWhileHidden = Effect.fnUntraced(function* (actor: OperationsActor) {
  yield* send(actor, { type: "PANE.HIDDEN" })
  yield* waitFor(actor, (snapshot) => snapshot.matches("hidden"))
  yield* longestArrives(actor)
  yield* send(actor, { type: "PANE.SHOWN" })
  yield* waitFor(actor, (snapshot) => snapshot.matches("shown"))
})

const reversed = Effect.fnUntraced(function* (actor: OperationsActor) {
  yield* send(actor, { type: "SORT.REVERSE" })
  yield* waitFor(actor, ({ context }) => operationsPane(context).cursor === 0)
})

const nextOperation = Effect.fnUntraced(function* (actor: OperationsActor) {
  yield* send(actor, { type: "CURSOR.NEXT" })
  yield* waitFor(actor, ({ context }) => operationsPane(context).cursor === 1)
})

const scrollCases = [
  {
    change: "j selects the next operation",
    subject: "changes",
    selectFast: false,
    apply: nextOperation,
    shows: { selected: Details.title("fast"), cursor: 1 },
  },
  {
    change: "an operation arrives at the top while the top row is selected",
    subject: "changes",
    selectFast: false,
    apply: longestArrives,
    shows: { selected: Details.title("aaa"), cursor: 0 },
  },
  {
    change: "an operation arrives above the selected one",
    subject: "stays",
    selectFast: true,
    apply: longestArrives,
    shows: { selected: Details.title("fast"), cursor: 2 },
  },
  {
    change: "an operation takes the top row while the pane is hidden",
    subject: "changes",
    selectFast: false,
    apply: longestArrivesWhileHidden,
    shows: { selected: Details.title("aaa"), cursor: 0 },
  },
  {
    change: "an operation arrives above the selected one while the pane is hidden",
    subject: "stays",
    selectFast: true,
    apply: longestArrivesWhileHidden,
    shows: { selected: Details.title("fast"), cursor: 2 },
  },
  {
    change: "reversing the order moves the selected operation's row",
    subject: "stays",
    selectFast: true,
    apply: reversed,
    shows: { selected: Details.title("fast"), cursor: 0 },
  },
]

for (const { where, layer } of spanStores) {
  describe(where, () => {
    const it = testEffect(Layer.mergeAll(layer, commandRequestsLayer))

    describe("operationsMachine details", () => {
      for (const { change, subject, selectFast, apply, shows } of scrollCases) {
        it.live(
          `scrolled details ${subject === "changes" ? "start from the top" : "stay scrolled"} when ${change}`,
          () =>
            Effect.gen(function* () {
              const actor = yield* showOperations

              if (selectFast) {
                yield* nextOperation(actor)
              }

              yield* send(actor, { type: "DETAILS.SCROLL_DOWN" })
              yield* send(actor, { type: "DETAILS.SCROLL_DOWN" })
              yield* waitFor(actor, ({ context }) => operationsPane(context).detailsTop === 2)
              yield* apply(actor)

              expect(selectedFacts(actor.getSnapshot().context)).toEqual({
                ...shows,
                detailsTop: subject === "changes" ? 0 : 2,
              })
            }),
        )
      }
    })
  })
}
