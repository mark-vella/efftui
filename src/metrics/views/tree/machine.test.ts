import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"

import { CommandRequest, CommandRequests } from "@efftui/commands/CommandRequests.ts"
import type { MetricsEvent } from "@efftui/metrics/machine.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import * as MetricsApp from "@efftui/testing/metrics-app.ts"
import * as MetricsSection from "@efftui/testing/metrics-section.ts"
import { appLayers } from "@efftui/testing/remote-session.ts"
import * as Details from "@efftui/ui/details.ts"

const times = (count: number, event: MetricsEvent) => Array.replicate(event, count)

const command = (type: "VALUE.COPY" | "DETAILS.SCROLL_DOWN"): MetricsEvent => ({
  type: "VIEW.COMMAND",
  command: { type },
})

const copied = CommandRequest.match({
  Copy: (copyRequest) => Option.flatMap(copyRequest.selected, (selectedRow) => selectedRow.copy),
  Reveal: () => Option.none(),
  Export: () => Option.none(),
  SaveTheme: () => Option.none(),
  Failed: () => Option.none(),
})

const described = (id: string) =>
  MetricsApp.observedHistogram(
    "b.latency",
    [
      [10, 2],
      [20, 3],
    ],
    { count: 6, sum: 70 },
    { route: "/a", method: "GET" },
    {
      description: id,
    },
  )

for (const { where, layer } of appLayers) {
  describe(where, () => {
    const it = testEffect(layer)

    it.live(
      "the selected metric copies its headline value, and a selected detail its own value named with its metric",
      () =>
        Effect.gen(function* () {
          const { metrics } = yield* MetricsSection.startMetricsApp([
            MetricsApp.frequency("http.status", { "200": 7, "500": 2 }),
          ])

          const requests = yield* CommandRequests

          yield* MetricsSection.sendAll(metrics.section, [
            command("VALUE.COPY"),
            ...times(2, { type: "CURSOR.NEXT" }),
            command("VALUE.COPY"),
          ])

          const copies = yield* requests.next.pipe(Effect.map(copied), Effect.replicateEffect(2))

          expect(copies).toEqual([
            Option.some({ name: "http.status", text: "9" }),
            Option.some({ name: "500 of http.status", text: "2" }),
          ])
        }),
    )

    it.live(
      "the details cursor resets when the selected metric changes, and is kept through detail rows and new metrics",
      () =>
        Effect.gen(function* () {
          const { metrics, app } = yield* MetricsSection.startMetricsApp([
            MetricsApp.counter("c.count", 1),
            described("Request time"),
          ])

          const copiedAtCursor = (events: ReadonlyArray<MetricsEvent>) =>
            Effect.map(MetricsSection.treeAfter(metrics, events), (pane) =>
              pane.detailsCursor.pipe(
                Option.flatMap((line) => Array.get(pane.details.full, line)),
                Option.flatMap(Details.copyOf),
                Option.map((copy) => copy.name),
              ),
            )

          const maybeScrolled = yield* copiedAtCursor([
            MetricsSection.listOf(10),
            ...times(2, command("DETAILS.SCROLL_DOWN")),
          ])

          const maybeOnItsDetail = yield* copiedAtCursor([{ type: "METRIC.EXPAND" }, { type: "CURSOR.NEXT" }])

          yield* app.report([
            MetricsApp.counter("a.first", 1),
            MetricsApp.counter("c.count", 1),
            described("Request time"),
          ])
          yield* MetricsSection.reach(metrics.section, (snapshot) => snapshot.context.views.length === 3)

          const maybeAfterNewMetric = yield* copiedAtCursor([])
          const maybeOnAnotherMetric = yield* copiedAtCursor(times(9, { type: "CURSOR.NEXT" }))

          expect([maybeScrolled, maybeOnItsDetail, maybeAfterNewMetric, maybeOnAnotherMetric]).toEqual([
            Option.some("the description of b.latency"),
            Option.some("the description of b.latency"),
            Option.some("the description of b.latency"),
            Option.some("the ID of c.count"),
          ])
        }),
    )
  })
}
