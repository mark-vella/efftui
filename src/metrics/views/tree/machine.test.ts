import { describe, expect } from "bun:test"
import { Array, Effect, Option } from "effect"

import { CommandRequest, CommandRequests } from "@efftui/commands/CommandRequests.ts"
import type { MetricsEvent } from "@efftui/metrics/machine.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { counter, frequency, observedHistogram } from "@efftui/testing/metrics-app.ts"
import { listOf, reach, sendAll, startMetricsApp, treeAfter } from "@efftui/testing/metrics-section.ts"
import * as Details from "@efftui/ui/details.ts"
import { appLayers } from "@efftui/testing/remote-session.ts"

const times = (count: number, event: MetricsEvent) => Array.replicate(event, count)

const command = (type: "VALUE.COPY" | "DETAILS.SCROLL_DOWN"): MetricsEvent => ({
  type: "VIEW.COMMAND",
  command: { type }
})

const copied = CommandRequest.match({
  Copy: ({ selected }) => Option.flatMap(selected, ({ copy }) => copy),
  Reveal: () => Option.none(),
  Export: () => Option.none(),
  SaveTheme: () => Option.none(),
  Failed: () => Option.none()
})

for (const { where, layer } of appLayers) {
  describe(where, () => {
    const it = testEffect(layer)

    describe("the Metrics' Tree view", () => {
      it.live(
        "the selected metric copies its headline value, and a selected detail its own value named with its metric",
        () =>
          Effect.gen(function* () {
            const { metrics } = yield* startMetricsApp([frequency("http.status", { "200": 7, "500": 2 })])
            const requests = yield* CommandRequests

            yield* sendAll(metrics.section, [
              command("VALUE.COPY"),
              ...times(2, { type: "CURSOR.NEXT" }),
              command("VALUE.COPY")
            ])

            const copies = yield* Effect.replicateEffect(Effect.map(requests.next, copied), 2)

            expect(copies).toEqual([
              Option.some({ name: "http.status", text: "9" }),
              Option.some({ name: "500 of http.status", text: "2" })
            ])
          })
      )

      it.live(
        "the details cursor resets when the selected metric changes, and is kept through detail rows and new metrics",
        () =>
          Effect.gen(function* () {
            const described = (id: string) =>
              observedHistogram(
                "b.latency",
                [
                  [10, 2],
                  [20, 3]
                ],
                { count: 6, sum: 70 },
                { route: "/a", method: "GET" },
                {
                  description: id
                }
              )

            const { metrics, app } = yield* startMetricsApp([counter("c.count", 1), described("Request time")])

            const copiedAtCursor = (events: ReadonlyArray<MetricsEvent>) =>
              Effect.map(treeAfter(metrics, events), (pane) =>
                Option.map(
                  Option.flatMap(
                    Option.flatMap(pane.detailsCursor, (line) => Array.get(pane.details.full, line)),
                    Details.copyOf
                  ),
                  ({ name }) => name
                )
              )

            const scrolled = yield* copiedAtCursor([listOf(10), ...times(2, command("DETAILS.SCROLL_DOWN"))])
            const onItsDetail = yield* copiedAtCursor([{ type: "METRIC.EXPAND" }, { type: "CURSOR.NEXT" }])

            yield* app.report([counter("a.first", 1), counter("c.count", 1), described("Request time")])
            yield* reach(metrics.section, (snapshot) => snapshot.context.views.length === 3)

            const afterNewMetric = yield* copiedAtCursor([])
            const onAnotherMetric = yield* copiedAtCursor(times(9, { type: "CURSOR.NEXT" }))

            expect([scrolled, onItsDetail, afterNewMetric, onAnotherMetric]).toEqual([
              Option.some("the description of b.latency"),
              Option.some("the description of b.latency"),
              Option.some("the description of b.latency"),
              Option.some("the ID of c.count")
            ])
          })
      )
    })
  })
}
