import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import * as DevToolsSchema from "effect/devtools/DevToolsSchema"

import { ClientId, SampleId } from "@efftui/devtools/domain.ts"
import { counter, observedHistogram } from "@efftui/testing/metrics-app.ts"

import { emptyFrame, frameHistory, framePolledAt, frameViews, observedFrame, SelectionGeneration } from "./frame.ts"
import type { MetricsFrame } from "./frame.ts"
import { SeriesHistory } from "./history.ts"
import { PolledMetrics, PollingStatus } from "./polling.ts"

const PolledMetricsJson = Schema.fromJsonString(Schema.toCodecJson(PolledMetrics))

const roundTrip = (polled: PolledMetrics) =>
  Schema.decodeSync(PolledMetricsJson)(Schema.encodeSync(PolledMetricsJson)(polled))

const client = ClientId.make(3)

const requestSamples = (frame: MetricsFrame) =>
  Record.get(frameHistory(frame), JSON.stringify(["Counter", "requests", null, []])).pipe(
    Option.filter(SeriesHistory.guards.Counter),
    Option.match({
      onNone: () => [],
      onSome: ({ samples }) => Array.map(samples, (sample) => [DateTime.toEpochMillis(sample.at), sample.value]),
    }),
  )

const snapshotAt = (sampleId: number, millis: number, requests: number) => ({
  clientId: client,
  sampleId: SampleId.make(sampleId),
  polledAt: DateTime.makeUnsafe(millis),
  snapshot: DevToolsSchema.MetricsSnapshot.make({
    metrics: [
      counter("requests", requests),
      observedHistogram("latency", [[10, requests]], { count: requests, sum: requests * 4 }),
    ],
  }),
})

describe("MetricsFrame", () => {
  test("an observed frame read back from JSON keeps its views, history and when it was polled", () => {
    const frame = Array.reduce(
      [snapshotAt(1, 1000, 2), snapshotAt(2, 1500, 5)],
      emptyFrame(Option.some(client), SelectionGeneration.make(4)),
      observedFrame,
    )

    const decoded = roundTrip({ status: PollingStatus.cases.Polling.make({ clientId: client }), frame })

    expect(decoded).toEqual({ status: PollingStatus.cases.Polling.make({ clientId: client }), frame })
    expect(Array.map(frameViews(decoded.frame), (view) => `${view.id} ${view.headline}`)).toEqual([
      "latency 4.00 (mean)",
      "requests 5",
    ])
    expect(Option.map(framePolledAt(decoded.frame), DateTime.toEpochMillis)).toEqual(Option.some(1500))
    expect(requestSamples(decoded.frame)).toEqual([
      [1000, 2],
      [1500, 5],
    ])
  })

  test("the empty frame with no active client reads back from JSON as itself", () => {
    const idle = {
      status: PollingStatus.cases.Idle.make({}),
      frame: emptyFrame(Option.none(), SelectionGeneration.make(0)),
    }

    expect(roundTrip(idle)).toEqual(idle)
  })
})
