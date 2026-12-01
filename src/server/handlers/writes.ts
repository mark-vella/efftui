import { Duration, Effect, Option, Stream } from "effect"
import { HttpApiBuilder } from "effect/http-api"

import { MetricsPoller } from "@efftui/metrics/poller.ts"
import { frameViews } from "@efftui/metrics/frame.ts"
import { clientsPage, metricsView } from "@efftui/server/views.ts"
import { SessionEndpoint } from "@efftui/server/SessionEndpoint.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import {
  Api,
  ClientNotConnected,
  ConsumerHeader,
  IngestStatus,
  IngestUnavailable,
  InvalidPollInterval,
  SessionExportFailed
} from "@efftui/server/Api.ts"
import { ingestStatusOf } from "@efftui/server/ingest.ts"
import { unnamedAgent } from "@efftui/session/consumer.ts"
import type { Consumer } from "@efftui/session/consumer.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import type { Polling } from "@efftui/session/SessionWrites.ts"

const consumerOf = (headers: { readonly [ConsumerHeader]?: Consumer }) => headers[ConsumerHeader] ?? unnamedAgent

const pollingView = ({ status, interval }: Polling) => ({ status, intervalMillis: Duration.toMillis(interval) })

export const WritesHandlers = HttpApiBuilder.group(
  Api,
  "writes",
  Effect.fn(function* (handlers) {
    const { id: instanceId } = yield* SessionEndpoint
    const writes = yield* SessionWrites
    const clients = yield* DevToolsClients
    const poller = yield* MetricsPoller

    const currentOf = <A>(source: Stream.Stream<A>) =>
      source.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption), Effect.orDie)

    const clientsProjection = currentOf(clients.observations.clients).pipe(
      Effect.map(({ revision, value }) => ({ revision, clients: clientsPage(value) }))
    )

    const ingestProjection = currentOf(clients.observations.status).pipe(
      Effect.map(({ revision, value }) => ({ revision, ingestStatus: ingestStatusOf(value) }))
    )

    const pollerProjection = currentOf(poller.observations).pipe(
      Effect.map(({ revision, value: { polled, interval } }) => ({
        revision,
        polling: { status: polled.status, intervalMillis: Duration.toMillis(interval) },
        metrics: metricsView(polled, frameViews(polled.frame).length, Number.POSITIVE_INFINITY)
      }))
    )

    const ingestStatus = Stream.runHead(clients.status).pipe(
      Effect.flatMap(Effect.fromOption),
      Effect.orDie,
      Effect.map(ingestStatusOf)
    )

    return handlers
      .handle("selectClient", ({ headers, payload }) => {
        const consumer = consumerOf(headers)

        return writes.selectClient(consumer, payload.clientId).pipe(
          Effect.flatMap(({ result, revision }) =>
            clientsProjection.pipe(
              Effect.map((projection) => ({ ...result, revision, consumer, instanceId, projection }))
            )
          ),
          Effect.catchTag("DevToolsClients.ClientNotConnected", ({ clientId }) =>
            Effect.fail(new ClientNotConnected({ clientId }))
          )
        )
      })
      .handle("setPolling", ({ headers, payload }) => {
        const consumer = consumerOf(headers)

        return writes
          .setPolling(consumer, {
            interval: Option.map(Option.fromUndefinedOr(payload.intervalMillis), Duration.millis),
            paused: Option.fromUndefinedOr(payload.paused)
          })
          .pipe(
            Effect.flatMap(({ result, revision }) =>
              pollerProjection.pipe(
                Effect.map((projection) => ({ ...pollingView(result), revision, consumer, instanceId, projection }))
              )
            ),
            Effect.catchTag("MetricsPoller.InvalidPollInterval", () =>
              Option.match(Option.fromUndefinedOr(payload.intervalMillis), {
                onNone: () => Effect.die("Invalid polling interval without a requested interval"),
                onSome: (intervalMillis) => Effect.fail(new InvalidPollInterval({ intervalMillis }))
              })
            )
          )
      })
      .handle("resetMetrics", ({ headers }) => {
        const consumer = consumerOf(headers)

        return writes
          .resetMetrics(consumer)
          .pipe(
            Effect.flatMap(({ result, revision }) =>
              pollerProjection.pipe(
                Effect.map((projection) => ({ ...pollingView(result), revision, consumer, instanceId, projection }))
              )
            )
          )
      })
      .handle("startServer", ({ headers }) => {
        const consumer = consumerOf(headers)

        return writes.startServer(consumer).pipe(
          Effect.flatMap(({ result, revision }) =>
            ingestProjection.pipe(
              Effect.map((projection) => ({
                ingestStatus: ingestStatusOf(result),
                revision,
                consumer,
                instanceId,
                projection
              }))
            )
          ),
          Effect.catchTag("DevToolsClients.ServerStartFailed", ({ port }) =>
            ingestStatus.pipe(
              Effect.flatMap((status) =>
                Effect.fail(
                  new IngestUnavailable({
                    port,
                    reason: IngestStatus.guards.Failed(status) ? status.reason : "OpenFailed"
                  })
                )
              )
            )
          )
        )
      })
      .handle("toggleServer", ({ headers }) => {
        const consumer = consumerOf(headers)

        return writes.toggleServer(consumer).pipe(
          Effect.flatMap(({ result, revision }) =>
            ingestProjection.pipe(
              Effect.map((projection) => ({
                ingestStatus: ingestStatusOf(result),
                revision,
                consumer,
                instanceId,
                projection
              }))
            )
          ),
          Effect.catchTag("DevToolsClients.ServerStartFailed", ({ port }) =>
            ingestStatus.pipe(
              Effect.flatMap((status) =>
                Effect.fail(
                  new IngestUnavailable({
                    port,
                    reason: IngestStatus.guards.Failed(status) ? status.reason : "OpenFailed"
                  })
                )
              )
            )
          )
        )
      })
      .handle("stopServer", ({ headers }) => {
        const consumer = consumerOf(headers)

        return writes.stopServer(consumer).pipe(
          Effect.flatMap(({ result, revision }) =>
            ingestProjection.pipe(
              Effect.map((projection) => ({
                ingestStatus: ingestStatusOf(result),
                revision,
                consumer,
                instanceId,
                projection
              }))
            )
          )
        )
      })
      .handle("exportSession", ({ headers }) => {
        const consumer = consumerOf(headers)

        return writes.exportSession(consumer).pipe(
          Effect.map(({ result, revision }) => ({ ...result, revision, consumer })),
          Effect.catchTag("SessionExport.ExportFailed", ({ kind }) => Effect.fail(new SessionExportFailed({ kind })))
        )
      })
  })
)
