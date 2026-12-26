import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"

import { DevToolsClients } from "@efftui/devtools/clients.ts"
import { MetricsPoller } from "@efftui/metrics/poller.ts"
import * as Api from "@efftui/server/Api.ts"
import { SessionEndpoint } from "@efftui/server/SessionEndpoint.ts"
import { ingestStatusOf } from "@efftui/server/ingest.ts"
import * as Views from "@efftui/server/views.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { unnamedAgent } from "@efftui/session/consumer.ts"
import type { Consumer } from "@efftui/session/consumer.ts"

const consumerOf = (headers: { readonly [Api.ConsumerHeader]?: Consumer }) =>
  headers[Api.ConsumerHeader] ?? unnamedAgent

const currentOf = <A>(source: Stream.Stream<A>) =>
  source.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption), Effect.orDie)

export const WritesHandlers = HttpApiBuilder.group(
  Api.Api,
  "writes",
  Effect.fn(function* (handlers) {
    const { id: instanceId } = yield* SessionEndpoint
    const writes = yield* SessionWrites
    const clients = yield* DevToolsClients
    const poller = yield* MetricsPoller

    const clientsProjection = currentOf(clients.observations.clients).pipe(
      Effect.map((written) => ({ revision: written.revision, clients: Views.clientsPage(written.value) })),
    )

    const ingestProjection = currentOf(clients.observations.status).pipe(
      Effect.map((written) => ({ revision: written.revision, ingestStatus: ingestStatusOf(written.value) })),
    )

    const pollerProjection = currentOf(poller.observations).pipe(
      Effect.map((written) => ({
        revision: written.revision,
        polling: Views.pollingView({ status: written.value.polled.status, interval: written.value.interval }),
        metrics: Views.completeMetricsView(written.value.polled),
      })),
    )

    const ingestStatus = currentOf(clients.status).pipe(Effect.map(ingestStatusOf))

    return handlers
      .handle("selectClient", (request) => {
        const consumer = consumerOf(request.headers)

        return writes.selectClient(consumer, request.payload.clientId).pipe(
          Effect.zipWith(clientsProjection, (written, projection) => ({
            ...written.result,
            revision: written.revision,
            consumer,
            instanceId,
            projection,
          })),
          Effect.catchTags({
            "DevToolsClients.ClientNotConnected": (notConnected) =>
              Api.ClientNotConnected.make({ clientId: notConnected.clientId }),
          }),
        )
      })
      .handle("setPolling", (request) => {
        const consumer = consumerOf(request.headers)

        return writes
          .setPolling(consumer, {
            interval: Option.fromUndefinedOr(request.payload.intervalMillis).pipe(Option.map(Duration.millis)),
            paused: Option.fromUndefinedOr(request.payload.paused),
          })
          .pipe(
            Effect.zipWith(pollerProjection, (written, projection) => ({
              ...Views.pollingView(written.result),
              revision: written.revision,
              consumer,
              instanceId,
              projection,
            })),
            Effect.catchTags({
              "MetricsPoller.InvalidPollInterval": () =>
                Option.match(Option.fromUndefinedOr(request.payload.intervalMillis), {
                  onNone: () => Effect.die("Invalid polling interval without a requested interval"),
                  onSome: (intervalMillis) => Api.InvalidPollInterval.make({ intervalMillis }),
                }),
            }),
          )
      })
      .handle("resetMetrics", (request) => {
        const consumer = consumerOf(request.headers)

        return writes.resetMetrics(consumer).pipe(
          Effect.zipWith(pollerProjection, (written, projection) => ({
            ...Views.pollingView(written.result),
            revision: written.revision,
            consumer,
            instanceId,
            projection,
          })),
        )
      })
      .handle("startServer", (request) => {
        const consumer = consumerOf(request.headers)

        return writes.startServer(consumer).pipe(
          Effect.zipWith(ingestProjection, (written, projection) => ({
            ingestStatus: ingestStatusOf(written.result),
            revision: written.revision,
            consumer,
            instanceId,
            projection,
          })),
          Effect.catchTags({
            "DevToolsClients.ServerStartFailed": (startFailed) =>
              ingestStatus.pipe(
                Effect.flatMap((status) =>
                  Api.IngestUnavailable.make({
                    port: startFailed.port,
                    reason: Api.IngestStatus.guards.Failed(status) ? status.reason : "OpenFailed",
                  }),
                ),
              ),
          }),
        )
      })
      .handle("toggleServer", (request) => {
        const consumer = consumerOf(request.headers)

        return writes.toggleServer(consumer).pipe(
          Effect.zipWith(ingestProjection, (written, projection) => ({
            ingestStatus: ingestStatusOf(written.result),
            revision: written.revision,
            consumer,
            instanceId,
            projection,
          })),
          Effect.catchTags({
            "DevToolsClients.ServerStartFailed": (startFailed) =>
              ingestStatus.pipe(
                Effect.flatMap((status) =>
                  Api.IngestUnavailable.make({
                    port: startFailed.port,
                    reason: Api.IngestStatus.guards.Failed(status) ? status.reason : "OpenFailed",
                  }),
                ),
              ),
          }),
        )
      })
      .handle("stopServer", (request) => {
        const consumer = consumerOf(request.headers)

        return writes.stopServer(consumer).pipe(
          Effect.zipWith(ingestProjection, (written, projection) => ({
            ingestStatus: ingestStatusOf(written.result),
            revision: written.revision,
            consumer,
            instanceId,
            projection,
          })),
        )
      })
      .handle("exportSession", (request) => {
        const consumer = consumerOf(request.headers)

        return writes.exportSession(consumer).pipe(
          Effect.map((written) => ({ ...written.result, revision: written.revision, consumer })),
          Effect.catchTags({
            "SessionExport.ExportFailed": (exportFailed) => Api.SessionExportFailed.make({ kind: exportFailed.kind }),
          }),
        )
      })
  }),
)
