import { expect } from "bun:test"
import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import * as DevToolsSchema from "effect/devtools/DevToolsSchema"

import { ClientId, SampleId } from "@efftui/devtools/domain.ts"
import { it } from "@efftui/testing/effect-test.ts"
import { counter, observedHistogram } from "@efftui/testing/metrics-app.ts"

import * as Frame from "./frame.ts"
import { SeriesHistory } from "./history.ts"
import { seriesKey } from "./metric-view.ts"
import { PolledMetrics, PollingStatus } from "./polling.ts"

const PolledMetricsJson = PolledMetrics.pipe(Schema.toCodecJson, Schema.fromJsonString)

const roundTrip = (polled: PolledMetrics) =>
  Function.pipe(polled, Schema.encodeEffect(PolledMetricsJson), Effect.flatMap(Schema.decodeEffect(PolledMetricsJson)))

const client = ClientId.make(3)

const requestSamples = (frame: Frame.MetricsFrame) =>
  Record.get(Frame.frameHistory(frame), seriesKey(counter("requests", 0))).pipe(
    Option.filter(SeriesHistory.guards.Counter),
    Option.match({
      onNone: () => [],
      onSome: (series) => Array.map(series.samples, (sample) => [DateTime.toEpochMillis(sample.at), sample.value]),
    }),
  )

const snapshotAt = (sampleId: number, polled: { readonly millis: number; readonly requests: number }) => ({
  clientId: client,
  sampleId: SampleId.make(sampleId),
  polledAt: DateTime.makeUnsafe(polled.millis),
  snapshot: DevToolsSchema.MetricsSnapshot.make({
    metrics: [
      counter("requests", polled.requests),
      observedHistogram("latency", [[10, polled.requests]], { count: polled.requests, sum: polled.requests * 4 }),
    ],
  }),
})

it.effect("an observed frame read back from JSON keeps its views, history and when it was polled", () =>
  Effect.gen(function* () {
    const frame = Array.reduce(
      [snapshotAt(1, { millis: 1000, requests: 2 }), snapshotAt(2, { millis: 1500, requests: 5 })],
      Frame.emptyFrame(Option.some(client), Frame.SelectionGeneration.make(4)),
      Frame.observedFrame,
    )

    const decoded = yield* roundTrip({ status: PollingStatus.cases.Polling.make({ clientId: client }), frame })

    expect(decoded).toEqual({ status: PollingStatus.cases.Polling.make({ clientId: client }), frame })
    expect(Array.map(Frame.frameViews(decoded.frame), (view) => `${view.id} ${view.headline}`)).toEqual([
      "latency 4.00 (mean)",
      "requests 5",
    ])
    expect(Option.map(Frame.framePolledAt(decoded.frame), DateTime.toEpochMillis)).toEqual(Option.some(1500))
    expect(requestSamples(decoded.frame)).toEqual([
      [1000, 2],
      [1500, 5],
    ])
  }),
)

it.effect("the empty frame with no active client reads back from JSON as itself", () =>
  Effect.gen(function* () {
    const idle = {
      status: PollingStatus.cases.Idle.make({}),
      frame: Frame.emptyFrame(Option.none(), Frame.SelectionGeneration.make(0)),
    }

    const decoded = yield* roundTrip(idle)

    expect(decoded).toEqual(idle)
  }),
)
