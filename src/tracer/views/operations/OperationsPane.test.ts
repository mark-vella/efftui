import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as TestHost from "effect/ui/testing/TestHost"

import { commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import type { CommandId } from "@efftui/keymap/keybind.ts"
import * as TestComponent from "@efftui/testing/component.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { spanStores } from "@efftui/testing/remote-session.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as Fixtures from "@efftui/tracer/fixtures.ts"
import * as Details from "@efftui/ui/details.ts"

import { OperationsMessage, OperationsPane } from "./OperationsPane.ts"
import { operationsPane } from "./pane.ts"
import type { OperationsState } from "./state.ts"

const spans = [
  Fixtures.span({ spanId: "slow", name: "slow", status: Fixtures.succeededBetween("0", "9000000") }),
  Fixtures.span({
    spanId: "fast",
    traceId: "trace-2",
    name: "fast",
    status: Fixtures.succeededBetween("0", "1000000"),
  }),
]

const showsOperations = (count: number) => (model: OperationsState) => operationsPane(model).window.total === count

const showing = Effect.fnUntraced(function* (shown: typeof spans) {
  yield* SpanStore.use((store) =>
    Effect.forEach(shown, (message) => store.ingest(Fixtures.reported(message)), { concurrency: 1, discard: true }),
  )

  const mounted = yield* TestHost.mount(OperationsPane, { focus: "main", active: true })

  mounted.send(OperationsMessage.ResizedBody({ body: { columns: 80, rows: 19 } }))
  yield* TestComponent.reach(mounted, showsOperations(shown.length))

  return mounted
})

const showOperations = showing(spans)

const tenOperations = Array.makeBy(10, (index) =>
  Fixtures.span({
    spanId: `span-${index}`,
    traceId: `trace-${index}`,
    name: `op-${index}`,
    status: Fixtures.succeededBetween("0", `${10 - index}000000`),
  }),
)

const visibleNames = (model: OperationsState) => Array.map(operationsPane(model).rows, (row) => row.name)

const selectedFacts = (context: OperationsState) => {
  const pane = operationsPane(context)

  return { selected: pane.details.full[0], cursor: pane.cursor, detailsTop: pane.detailsTop }
}

type MountedPane = Effect.Success<typeof showOperations>

const longestArrives = Effect.fnUntraced(function* (mounted: MountedPane) {
  yield* SpanStore.use((store) =>
    store.ingest(
      Fixtures.reported(
        Fixtures.span({
          spanId: "aaa",
          traceId: "trace-3",
          name: "aaa",
          status: Fixtures.succeededBetween("0", "20000000"),
        }),
      ),
    ),
  )
  yield* TestComponent.reach(mounted, showsOperations(3))
})

const longestArrivesWhileHidden = Effect.fnUntraced(function* (mounted: MountedPane) {
  mounted.setProps({ focus: "main", active: false })
  yield* TestComponent.reach(mounted, () => true)
  yield* longestArrives(mounted)
  mounted.setProps({ focus: "main", active: true })
  yield* TestComponent.reach(mounted, () => true)
})

const reversed = Effect.fnUntraced(function* (mounted: MountedPane) {
  yield* TestComponent.press("operations.reverse")
  yield* TestComponent.reach(mounted, (model) => operationsPane(model).cursor === 0)
})

const nextOperation = Effect.fnUntraced(function* (mounted: MountedPane) {
  yield* TestComponent.press("operations.next")
  yield* TestComponent.reach(mounted, (model) => operationsPane(model).cursor === 1)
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
    const it = testEffect(
      Layer.mergeAll(layer, commandRequestsLayer).pipe(Layer.provideMerge(TestComponent.componentHost)),
    )

    describe("operations pane details", () => {
      for (const { change, subject, selectFast, apply, shows } of scrollCases) {
        it.live(
          `scrolled details ${subject === "changes" ? "start from the top" : "stay scrolled"} when ${change}`,
          () =>
            Effect.gen(function* () {
              const mounted = yield* showOperations

              if (selectFast) {
                yield* nextOperation(mounted)
              }

              yield* TestComponent.press("details.down", "details.down")
              yield* TestComponent.reach(mounted, (model) => operationsPane(model).detailsTop === 2)
              yield* apply(mounted)

              expect(selectedFacts(TestComponent.modelOf(mounted))).toEqual({
                ...shows,
                detailsTop: subject === "changes" ? 0 : 2,
              })
            }),
        )
      }

      it.live("moving the cursor keeps the values every row is drawn from, so the view reuses the rows", () =>
        Effect.gen(function* () {
          const mounted = yield* showing(tenOperations)
          const before = operationsPane(TestComponent.modelOf(mounted))

          yield* nextOperation(mounted)

          const after = operationsPane(TestComponent.modelOf(mounted))

          expect(after.columns).toBe(before.columns)
          expect(after.longestTotal).toBe(before.longestTotal)
          expect(after.rows).toHaveLength(6)
          expect(Array.every(after.rows, (row, index) => row === before.rows[index])).toBe(true)
        }),
      )

      it.live("moving the cursor past the last visible row scrolls the rows with it, and back up past the first", () =>
        Effect.gen(function* () {
          const mounted = yield* showing(tenOperations)

          const pressed = Effect.fnUntraced(function* (times: number, key: CommandId, selected: number) {
            yield* TestComponent.press(...Array.replicate(key, times))
            yield* TestComponent.reach(mounted, (model) =>
              Option.contains(operationsPane(model).window.selected, selected),
            )

            return visibleNames(TestComponent.modelOf(mounted))
          })

          const scrolled = {
            before: visibleNames(TestComponent.modelOf(mounted)),
            atTheEnd: yield* pressed(9, "operations.next", 9),
            backUp: yield* pressed(8, "operations.prev", 1),
          }

          expect(scrolled).toEqual({
            before: ["op-0", "op-1", "op-2", "op-3", "op-4", "op-5"],
            atTheEnd: ["op-4", "op-5", "op-6", "op-7", "op-8", "op-9"],
            backUp: ["op-1", "op-2", "op-3", "op-4", "op-5", "op-6"],
          })
        }),
      )
    })
  })
}
