import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Option from "effect/Option"
import * as Record from "effect/Record"

import { ClientInfo } from "@efftui/devtools/domain.ts"
import type { ClientsView, ServerStatus } from "@efftui/devtools/domain.ts"
import { MetricsFrame } from "@efftui/metrics/frame.ts"
import { SeriesHistory } from "@efftui/metrics/history.ts"
import { MetricView } from "@efftui/metrics/metric-view.ts"
import type { PolledMetrics, PollingStatus } from "@efftui/metrics/polling.ts"

import type { ClientsPage, MetricsView, PollingView, SessionInfo } from "./Api.ts"
import type { SessionEndpoint } from "./SessionEndpoint.ts"
import { encodedSize, fit, ResponseByteBudget } from "./budget.ts"
import { ingestStatusOf } from "./ingest.ts"

export const DefaultSeriesLimit = 100

const clientSize = encodedSize(ClientInfo)

const viewSize = encodedSize(MetricView)

const seriesSize = encodedSize(SeriesHistory)

export const sessionInfo = (endpoint: SessionEndpoint["Service"], status: ServerStatus): SessionInfo => ({
  id: endpoint.id,
  version: endpoint.version,
  pid: endpoint.pid,
  port: endpoint.port,
  apiUrl: endpoint.apiUrl,
  devtoolsUrl: endpoint.devtoolsUrl,
  cwd: endpoint.cwd,
  ingestStatus: ingestStatusOf(status),
})

export const clientsPage = ({ clients, active }: ClientsView): ClientsPage => {
  const fitted = fit(
    Array.map(clients, (client) => ({ value: client, clipped: 0 })),
    clients.length,
    ResponseByteBudget,
    clientSize,
  )

  return { clients: fitted.items, active, meta: fitted.meta }
}

export const pollingView = (status: PollingStatus, interval: Duration.Duration): PollingView => ({
  status,
  intervalMillis: Duration.toMillis(interval),
})

/** The frame with at most `limit` series, and their history, within `budget` bytes. */
export const metricsView = ({ status, frame }: PolledMetrics, limit: number, budget = ResponseByteBudget) =>
  MetricsFrame.match(frame, {
    Empty: (empty): MetricsView => ({
      status,
      frame: empty,
      meta: fit([], limit, budget, viewSize).meta,
    }),
    Observed: (observed): MetricsView => {
      const sizeOf = (view: MetricView) =>
        viewSize(view) + Option.match(Record.get(observed.history, view.key), { onNone: () => 0, onSome: seriesSize })

      const fitted = fit(
        Array.map(observed.views, (view) => ({ value: view, clipped: 0 })),
        limit,
        budget,
        sizeOf,
      )

      const keys = Array.map(fitted.items, (view) => view.key)

      return {
        status,
        frame: MetricsFrame.cases.Observed.make({
          clientId: observed.clientId,
          selectionGeneration: observed.selectionGeneration,
          sampleId: observed.sampleId,
          polledAt: observed.polledAt,
          views: fitted.items,
          history: Record.filter(observed.history, (_, key) => Array.contains(keys, key)),
        }),
        meta: fitted.meta,
      }
    },
  })
