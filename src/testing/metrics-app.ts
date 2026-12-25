import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Record from "effect/Record"
import * as Ref from "effect/Ref"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as String from "effect/String"
import * as SubscriptionRef from "effect/SubscriptionRef"
import * as DevToolsSchema from "effect/devtools/DevToolsSchema"
import * as Socket from "effect/socket/Socket"

import { layerWebSocketConstructor } from "@efftui/devtools/bun-websocket-client.ts"
import * as DevToolsDomain from "@efftui/devtools/domain.ts"
import * as MetricsFrame from "@efftui/metrics/frame.ts"
import { MetricsPoller, Refreshed } from "@efftui/metrics/poller.ts"
import { PollingStatus } from "@efftui/metrics/polling.ts"
import type { PolledMetrics } from "@efftui/metrics/polling.ts"
import { sessionWritesLayer } from "@efftui/session/SessionWrites.ts"
import * as Projection from "@efftui/session/projection.ts"

const decodeMetricsRequest = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.toCodecJson(DevToolsSchema.MetricsRequest)),
)

const encodeSnapshot = Schema.encodeResult(Schema.fromJsonString(Schema.toCodecJson(DevToolsSchema.MetricsSnapshot)))

const snapshotLine = (metrics: ReadonlyArray<DevToolsSchema.Metric>) => {
  const encoded = encodeSnapshot(DevToolsSchema.MetricsSnapshot.make({ metrics }))

  return `${Result.getOrThrow(encoded)}\n`
}

const metricsRequestCount = (frame: string) =>
  Array.countBy(String.split(frame, "\n"), (line) => Option.isSome(decodeMetricsRequest(line)))

type MetricsAppOptions = {
  readonly unanswered?: ReadonlyArray<number> | undefined
  readonly name?: string | undefined
}

/**
 * A DevTools client named `name` (by default `metrics-app`) on the server at `port` that answers every metrics request
 * with its current metrics, except the request numbers (from 1) listed in `unanswered`. `report` replaces the metrics,
 * `requests` counts the metrics requests received, `requested(count)` waits until that many have arrived, and `send`
 * sends the current metrics unasked.
 */
export const connectMetricsApp = Effect.fnUntraced(function* (
  port: number,
  metrics: ReadonlyArray<DevToolsSchema.Metric>,
  options: MetricsAppOptions = {},
) {
  const { unanswered = [], name = "metrics-app" } = options

  const socket = yield* Socket.makeWebSocket(`ws://localhost:${port}/?name=${name}`)
  const reader = yield* socket.reader
  const writer = yield* socket.writer
  const current = yield* Ref.make(metrics)
  const requests = yield* SubscriptionRef.make(0)

  const send = Ref.get(current).pipe(Effect.flatMap((latest) => writer.write(snapshotLine(latest))))

  const answer = SubscriptionRef.updateAndGet(requests, (count) => count + 1).pipe(
    Effect.flatMap((request) => (Array.contains(unanswered, request) ? Effect.void : send)),
  )

  const receive = (frame: string) => Effect.replicateEffect(answer, metricsRequestCount(frame), { discard: true })

  yield* reader.pull.pipe(
    Effect.flatMap((frames) =>
      Effect.forEach(Array.filter(frames, Predicate.isString), receive, { concurrency: 1, discard: true }),
    ),
    Effect.forever,
    Effect.ignore({ log: "Debug" }),
    Effect.forkScoped,
  )

  return {
    report: (next: ReadonlyArray<DevToolsSchema.Metric>) => Ref.set(current, next),
    requests: SubscriptionRef.get(requests),
    requested: (count: number) =>
      SubscriptionRef.changes(requests).pipe(
        Stream.filter((received) => received >= count),
        Stream.runHead,
        Effect.asVoid,
      ),
    send: send.pipe(Effect.orDie),
  }
}, Effect.provide(layerWebSocketConstructor))

export type MetricsApp = Effect.Success<ReturnType<typeof connectMetricsApp>>

type Labels = {
  readonly description?: string | undefined
  readonly attributes?: Record<string, string> | undefined
}

const startsWithId = (args: IArguments) => Predicate.isString(args[0])

export const counter: {
  (count: number | bigint, attributes?: Record<string, string>, labels?: Labels): (id: string) => DevToolsSchema.Metric
  (id: string, count: number | bigint, attributes?: Record<string, string>, labels?: Labels): DevToolsSchema.Metric
} = Function.dual(
  startsWithId,
  (
    id: string,
    count: number | bigint,
    attributes?: Record<string, string>,
    labels: Labels = {},
  ): DevToolsSchema.Metric => ({
    id,
    type: "Counter",
    description: labels.description,
    attributes,
    state: { count, incremental: false },
  }),
)

export const gauge: {
  (value: number | bigint, labels?: Labels): (id: string) => DevToolsSchema.Metric
  (id: string, value: number | bigint, labels?: Labels): DevToolsSchema.Metric
} = Function.dual(startsWithId, (id: string, value: number | bigint, labels: Labels = {}): DevToolsSchema.Metric => ({
  id,
  type: "Gauge",
  description: labels.description,
  attributes: labels.attributes,
  state: { value },
}))

export const frequency: {
  (occurrences: Record<string, number>, labels?: Labels): (id: string) => DevToolsSchema.Metric
  (id: string, occurrences: Record<string, number>, labels?: Labels): DevToolsSchema.Metric
} = Function.dual(
  startsWithId,
  (id: string, occurrences: Record<string, number>, labels: Labels = {}): DevToolsSchema.Metric => ({
    id,
    type: "Frequency",
    description: labels.description,
    attributes: labels.attributes,
    state: { occurrences: new Map(Record.toEntries(occurrences)) },
  }),
)

export const histogram: {
  (bounds: ReadonlyArray<number>): (id: string) => DevToolsSchema.Metric
  (id: string, bounds: ReadonlyArray<number>): DevToolsSchema.Metric
} = Function.dual(2, (id: string, bounds: ReadonlyArray<number>): DevToolsSchema.Metric => ({
  id,
  type: "Histogram",
  description: undefined,
  attributes: undefined,
  state: { buckets: Array.map(bounds, (bound) => [bound, 0] as const), count: 0, min: 0, max: 0, sum: 0 },
}))

type Lifetime = {
  readonly count: number
  readonly sum: number
  readonly min?: number | undefined
  readonly max?: number | undefined
}

type CumulativeBuckets = ReadonlyArray<readonly [bound: number, observations: number]>

export const observedHistogram: {
  (
    cumulative: CumulativeBuckets,
    lifetime: Lifetime,
    attributes?: Record<string, string>,
    labels?: Labels,
  ): (id: string) => DevToolsSchema.Metric
  (
    id: string,
    cumulative: CumulativeBuckets,
    lifetime: Lifetime,
    attributes?: Record<string, string>,
    labels?: Labels,
  ): DevToolsSchema.Metric
} = Function.dual(
  startsWithId,
  (
    id: string,
    cumulative: CumulativeBuckets,
    lifetime: Lifetime,
    attributes?: Record<string, string>,
    labels: Labels = {},
  ): DevToolsSchema.Metric => ({
    id,
    type: "Histogram",
    description: labels.description,
    attributes,
    state: {
      buckets: cumulative,
      count: lifetime.count,
      min: lifetime.min ?? 0,
      max: lifetime.max ?? 0,
      sum: lifetime.sum,
    },
  }),
)

type Quantiles = ReadonlyArray<readonly [quantile: number, value: number | undefined]>

export const summary: {
  (quantiles: Quantiles, lifetime?: Lifetime, labels?: Labels): (id: string) => DevToolsSchema.Metric
  (id: string, quantiles: Quantiles, lifetime?: Lifetime, labels?: Labels): DevToolsSchema.Metric
} = Function.dual(
  startsWithId,
  (
    id: string,
    quantiles: Quantiles,
    lifetime: Lifetime = { count: 0, sum: 0 },
    labels: Labels = {},
  ): DevToolsSchema.Metric => ({
    id,
    type: "Summary",
    description: labels.description,
    attributes: labels.attributes,
    state: {
      quantiles,
      count: lifetime.count,
      min: lifetime.min ?? 0,
      max: lifetime.max ?? 0,
      sum: lifetime.sum,
    },
  }),
)

type Polling = {
  readonly client: DevToolsDomain.ClientId
  readonly every: Duration.Duration
}

type Polls = Array.NonEmptyReadonlyArray<ReadonlyArray<DevToolsSchema.Metric>>

/** A `MetricsPoller` that polled `client` once for each of `polls`, `every` apart, the last just now. */
export const polledMetrics: {
  (polling: Polling): (polls: Polls) => Layer.Layer<MetricsPoller>
  (polls: Polls, polling: Polling): Layer.Layer<MetricsPoller>
} = Function.dual(2, (polls: Polls, polling: Polling) =>
  Layer.effect(
    MetricsPoller,
    Effect.gen(function* () {
      const now = yield* DateTime.now

      const observed = Array.map(polls, (metrics, poll): DevToolsDomain.ObservedSnapshot => ({
        clientId: polling.client,
        sampleId: DevToolsDomain.SampleId.make(poll + 1),
        polledAt: DateTime.subtractDuration(now, Duration.times(polling.every, polls.length - 1 - poll)),
        snapshot: DevToolsSchema.MetricsSnapshot.make({ metrics }),
      }))

      const observing: PolledMetrics = {
        status: PollingStatus.cases.Polling.make({ clientId: polling.client }),
        frame: Array.reduce(
          observed,
          MetricsFrame.emptyFrame(Option.some(polling.client), MetricsFrame.SelectionGeneration.make(1)),
          MetricsFrame.observedFrame,
        ),
      }

      const paused: PolledMetrics = {
        status: PollingStatus.cases.Paused.make({ clientId: polling.client }),
        frame: MetricsFrame.emptyFrame(Option.some(polling.client), MetricsFrame.SelectionGeneration.make(1)),
      }

      const state = yield* Projection.make({ polled: observing, interval: polling.every })
      const current = Projection.get(state).pipe(Effect.map((projected) => projected.polled))
      const setPolled = (polled: PolledMetrics) => Projection.update(state, (projected) => ({ ...projected, polled }))

      return MetricsPoller.of({
        observations: Projection.observations(state),
        changes: Projection.changes(state).pipe(
          Stream.map((projected) => projected.polled),
          Stream.changes,
        ),
        current,
        latest: current.pipe(Effect.map((polled) => MetricsFrame.frameViews(polled.frame))),
        pollInterval: Projection.changes(state).pipe(
          Stream.map((projected) => projected.interval),
          Stream.changes,
        ),
        refresh: Effect.fn("MetricsPoller.refresh")(() =>
          current.pipe(Effect.map((polled) => Refreshed.Recorded({ polled }))),
        ),
        setPollInterval: Effect.fn("MetricsPoller.setPollInterval")((interval) =>
          Projection.update(state, (projected) => ({ ...projected, interval })),
        ),
        pause: Projection.update(state, (projected) => ({
          ...projected,
          polled: { ...projected.polled, status: paused.status },
        })),
        reset: setPolled(paused),
        resume: setPolled(observing),
      })
    }),
  ),
)

const withWrites = (poller: Layer.Layer<MetricsPoller>) =>
  Layer.fresh(sessionWritesLayer).pipe(Layer.provideMerge(poller))

export const writablePolledMetrics: {
  (polling: Polling): (polls: Polls) => ReturnType<typeof withWrites>
  (polls: Polls, polling: Polling): ReturnType<typeof withWrites>
} = Function.dual(2, (polls: Polls, polling: Polling) => withWrites(polledMetrics(polls, polling)))
