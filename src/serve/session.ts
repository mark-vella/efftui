import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Stream from "effect/Stream"

import { SessionConfig } from "@efftui/config/SessionConfig.ts"
import { AgentIdleTimeout, debugAuthorityLayer } from "@efftui/debugger/DebugAuthority.ts"
import * as DevToolsClients from "@efftui/devtools/clients.ts"
import { InitialPollInterval, metricsPollerLayer } from "@efftui/metrics/poller.ts"
import { sessionExportLayer } from "@efftui/session/SessionExport.ts"
import { sessionWritesLayer } from "@efftui/session/SessionWrites.ts"
import { SpanStore, spanStoreLayer } from "@efftui/tracer/SpanStore.ts"

export const spansFromEveryClient = Layer.effectDiscard(
  Effect.gen(function* () {
    const clients = yield* DevToolsClients.DevToolsClients
    const store = yield* SpanStore

    yield* clients.reports.pipe(Stream.runForEach(store.ingest), Effect.forkScoped)
    yield* clients.departures.pipe(Stream.runForEach(store.ingest), Effect.forkScoped)
  }),
)

const collection = Layer.mergeAll(spanStoreLayer, metricsPollerLayer, debugAuthorityLayer).pipe(
  Layer.provideMerge(DevToolsClients.devToolsClientsLayer),
)

/**
 * What a session collects and who may change it, without a terminal or a renderer: the DevTools clients and their
 * spans and metrics, the debugger authority, the shared writes and the export. The TUI and `efftui serve` both build it.
 */
export const sessionServices = sessionWritesLayer.pipe(
  Layer.provideMerge(sessionExportLayer),
  Layer.provideMerge(spansFromEveryClient.pipe(Layer.provideMerge(collection))),
)

/** The DevTools address, the first poll interval and the agent idle bound, as `SessionConfig` sets them. */
export const configuredReferences = Layer.effectContext(
  SessionConfig.useSync((config) =>
    Context.make(DevToolsClients.ServerHost, config.settings.server.host).pipe(
      Context.add(DevToolsClients.ServerPort, config.settings.server.port),
      Context.add(InitialPollInterval, Duration.millis(config.settings.metrics.pollInterval)),
      Context.add(AgentIdleTimeout, Duration.seconds(config.settings.debugger.agentIdleTimeout)),
    ),
  ),
)
