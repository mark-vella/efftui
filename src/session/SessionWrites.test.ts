import { expect } from "bun:test"
import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Stream from "effect/Stream"

import { BunServices } from "@effect/platform-bun"
import { DevToolsClients, devToolsClientsLayer } from "@efftui/devtools/clients.ts"
import { ClientId, ServerStatus } from "@efftui/devtools/domain.ts"
import * as MetricsFrame from "@efftui/metrics/frame.ts"
import { MetricsPoller, metricsPollerLayer } from "@efftui/metrics/poller.ts"
import { PollingStatus } from "@efftui/metrics/polling.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { connectMetricsApp, counter } from "@efftui/testing/metrics-app.ts"
import { spanStoreLayer } from "@efftui/tracer/SpanStore.ts"

import { sessionExportLayer } from "./SessionExport.ts"
import { SessionWrites, sessionWritesLayer } from "./SessionWrites.ts"
import { tuiConsumer } from "./consumer.ts"
import type { Consumer } from "./consumer.ts"
import { SessionRevision } from "./writes.ts"

const it = testEffect(
  sessionWritesLayer.pipe(
    Layer.provideMerge(sessionExportLayer),
    Layer.provideMerge(Layer.mergeAll(spanStoreLayer, metricsPollerLayer)),
    Layer.provideMerge(devToolsClientsLayer),
    Layer.provideMerge(BunServices.layer),
  ),
)

const claude: Consumer = { kind: "agent", name: "claude" }

const listeningPort = DevToolsClients.use((clients) =>
  clients.start(0).pipe(
    Effect.andThen(
      clients.status.pipe(
        Stream.filter(ServerStatus.$is("Listening")),
        Stream.runHead,
        Effect.flatMap(Effect.fromOption),
      ),
    ),
    Effect.map((listening) => listening.port),
  ),
)

it.live("a reset written while a selection is taking effect applies to the client selected, and holds", () =>
  Effect.gen(function* () {
    const writes = yield* SessionWrites
    const poller = yield* MetricsPoller
    const port = yield* listeningPort

    yield* connectMetricsApp(port, [counter("requests", 1)], { name: "first" })
    yield* poller.changes.pipe(
      Stream.filter((next) => Option.contains(MetricsFrame.frameClient(next.frame), ClientId.make(1))),
      Stream.runHead,
    )
    yield* connectMetricsApp(port, [counter("requests", 2)], { name: "second", unanswered: [1] })
    yield* DevToolsClients.use((clients) =>
      clients.clients.pipe(
        Stream.filter((view) => view.clients.length === 2),
        Stream.runHead,
      ),
    )

    const [selected, reset] = yield* Effect.all(
      [writes.selectClient(claude, ClientId.make(2)), writes.resetMetrics(tuiConsumer)],
      { concurrency: 2 },
    )

    const polled = yield* poller.current

    expect([selected.revision, reset.revision, reset.result.status]).toEqual([
      SessionRevision.make(1),
      SessionRevision.make(2),
      PollingStatus.cases.Paused.make({ clientId: ClientId.make(2) }),
    ])
    expect([polled.status, polled.frame]).toEqual([
      PollingStatus.cases.Paused.make({ clientId: ClientId.make(2) }),
      MetricsFrame.MetricsFrame.cases.Empty.make({
        clientId: Option.some(ClientId.make(2)),
        selectionGeneration: MetricsFrame.SelectionGeneration.make(2),
      }),
    ])
  }),
)

it.effect("of interval writes made at once, each answers its own interval and the last revision's interval holds", () =>
  Effect.gen(function* () {
    const writes = yield* SessionWrites
    const poller = yield* MetricsPoller
    const requested = Array.map(Array.range(1, 20), (index) => Duration.millis(index * 100))

    const written = yield* Effect.forEach(
      requested,
      (interval) => writes.setPolling(claude, { interval: Option.some(interval), paused: Option.none() }),
      { concurrency: "unbounded" },
    )

    const maybeCurrent = yield* poller.pollInterval.pipe(Stream.runHead)

    const byRevision = Array.sort(
      written,
      Order.mapInput(Order.Number, (write: { readonly revision: SessionRevision }) => write.revision),
    )

    expect(Array.map(written, (write) => Duration.toMillis(write.result.interval))).toEqual(
      Array.map(requested, Duration.toMillis),
    )
    expect(Array.map(byRevision, (write) => write.revision)).toEqual(
      Array.map(Array.range(1, 20), (revision) => SessionRevision.make(revision)),
    )
    expect(
      Function.pipe(
        byRevision,
        Array.last,
        Option.map((write) => write.result.interval),
      ),
    ).toEqual(maybeCurrent)
  }),
)
