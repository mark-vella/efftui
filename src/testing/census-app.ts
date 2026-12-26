import { setSystemTime } from "bun:test"
import * as Array from "effect/Array"
import * as BigInt from "effect/BigInt"
import * as Clock from "effect/Clock"
import * as Config from "effect/Config"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import type { AppLayer } from "@efftui/app/runtime.ts"
import { ClientId } from "@efftui/devtools/domain.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import * as TracerFixtures from "@efftui/tracer/fixtures.ts"

import * as AppLayers from "./app-layer.ts"
import { checkoutSession, attachableTo } from "./debug-session.ts"
import * as MetricsApp from "./metrics-app.ts"
import { serving } from "./populated-app.ts"

/** Where the frame census writes its frames; it runs only when this is set. */
export const censusDirectory = Effect.runSync(Config.String("EFFTUI_FRAME_CENSUS_DIR").pipe(Config.option))

const frozenAt = DateTime.makeUnsafe("2026-09-21T14:00:00Z")

const frozenMillis = DateTime.toEpochMillis(frozenAt)

const frozenNanos = BigInt.BigInt(frozenMillis) * 1_000_000n

/** Holds `Date` at `frozenAt` while timers keep running. */
export const freezeSystemTime = () => setSystemTime(frozenMillis)

export const thawSystemTime = () => setSystemTime()

/** A clock whose wall time stays at `frozenAt` while its timers and monotonic time run on the live clock. */
export const frozenClock = Layer.effect(
  Clock.Clock,
  Clock.clockWith((live) =>
    Effect.succeed<Clock.Clock>({
      currentTimeMillisUnsafe: () => frozenMillis,
      currentTimeMillis: Effect.succeed(frozenMillis),
      currentTimeNanosUnsafe: () => frozenNanos,
      currentTimeNanos: Effect.succeed(frozenNanos),
      monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
      monotonicTimeNanos: live.monotonicTimeNanos,
      sleep: (duration) => live.sleep(duration),
    }),
  ),
)

const runningSpan = TracerFixtures.span({
  spanId: "export",
  traceId: "trace-export",
  name: "Report.export",
  status: TracerFixtures.startedAt(`${frozenNanos - 2_500_000_000n}`),
})

const tracing = Layer.effectDiscard(
  SpanStore.use((store) =>
    Effect.forEach(
      [...TracerFixtures.checkoutTraces(6), runningSpan],
      (message) => store.ingest(TracerFixtures.reported(message)),
      {
        concurrency: 1,
        discard: true,
      },
    ),
  ),
)

const poll = (seen: {
  readonly requests: number
  readonly inFlight: number
  readonly latency: readonly [number, number, number, number]
  readonly errors: number
}) => {
  const { requests, inFlight, latency, errors } = seen

  return [
    MetricsApp.summary(
      "db.query",
      [
        [0.5, 10 + requests],
        [0.99, 30 + inFlight],
      ],
      { count: latency[2] * 2, sum: latency[3] * 2, min: 1, max: 60 },
      { description: "Query time", attributes: { unit: "ms" } },
    ),
    MetricsApp.gauge("http.in_flight", inFlight),
    MetricsApp.observedHistogram(
      "http.latency",
      [
        [10, latency[0]],
        [20, latency[1]],
        [50, latency[2]],
      ],
      { count: latency[2], sum: latency[3], min: 4, max: 31 },
      { unit: "ms", route: "/checkout" },
      { description: "Request time" },
    ),
    MetricsApp.counter("http.requests", requests),
    MetricsApp.frequency("http.status", { "200": requests - errors, "500": errors }),
    ...Array.map(Array.range(1, 30), (index) =>
      MetricsApp.counter(`queue.${`${index}`.padStart(2, "0")}.depth`, index * requests),
    ),
  ]
}

const polling = MetricsApp.polledMetrics(
  [
    poll({ requests: 0, inFlight: 1, latency: [0, 0, 0, 0], errors: 0 }),
    poll({ requests: 2, inFlight: 3, latency: [1, 2, 3, 45], errors: 0 }),
    poll({ requests: 6, inFlight: 2, latency: [2, 4, 5, 75], errors: 1 }),
    poll({ requests: 12, inFlight: 4, latency: [2, 5, 7, 125], errors: 2 }),
  ],
  { client: ClientId.make(1), every: Duration.millis(500) },
)

const onFrozenClock = (layer: AppLayer): AppLayer => layer.pipe(Layer.provideMerge(frozenClock))

/**
 * The app with two clients, six checkout traces and one running export, metrics polled four times and a paused debug
 * session to attach to, on a frozen clock and a server listening on port 34437. Its Span Stack folds `Payment.*` spans;
 * `settings` add to those of the config file.
 */
export const censusApp = (settings: Parameters<typeof AppLayers.appConfigTestLayer>[0] = {}): AppLayer =>
  onFrozenClock(
    attachableTo(checkoutSession, {
      base: tracing.pipe(
        Layer.provideMerge(serving(["checkout", "worker"])),
        Layer.provideMerge(polling),
        Layer.provideMerge(
          AppLayers.appLayerWith(
            AppLayers.appConfigTestLayer({
              server: { port: 0 },
              debug: { spanStackIgnoreList: ["Payment.*"] },
              ...settings,
            }),
          ),
        ),
      ),
    }),
  )

/** The app with no client, span, metric or debug session, on a frozen clock and a server listening on port 34437. */
export const emptyCensusApp: AppLayer = onFrozenClock(serving([]).pipe(Layer.provideMerge(AppLayers.appLayerOn(0))))
