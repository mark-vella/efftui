import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Record from "effect/Record"

import * as DevToolsDomain from "@efftui/devtools/domain.ts"
import { frameViews, MetricsFrame } from "@efftui/metrics/frame.ts"
import { SeriesHistory } from "@efftui/metrics/history.ts"
import { MetricView } from "@efftui/metrics/metric-view.ts"
import type { PolledMetrics } from "@efftui/metrics/polling.ts"
import type { Polling } from "@efftui/session/SessionWrites.ts"

import type * as Api from "./Api.ts"
import type { SessionEndpoint } from "./SessionEndpoint.ts"
import * as Budget from "./budget.ts"
import { ingestStatusOf } from "./ingest.ts"

export const DefaultSeriesLimit = 100

const clientSize = Budget.encodedSize(DevToolsDomain.ClientInfo)

const viewSize = Budget.encodedSize(MetricView)

const seriesSize = Budget.encodedSize(SeriesHistory)

export const sessionInfo = (session: {
  readonly endpoint: SessionEndpoint["Service"]
  readonly status: DevToolsDomain.ServerStatus
}): Api.SessionInfo => ({
  id: session.endpoint.id,
  version: session.endpoint.version,
  pid: session.endpoint.pid,
  port: session.endpoint.port,
  apiUrl: session.endpoint.apiUrl,
  devtoolsUrl: session.endpoint.devtoolsUrl,
  cwd: session.endpoint.cwd,
  ingestStatus: ingestStatusOf(session.status),
})

export const clientsPage = (view: DevToolsDomain.ClientsView): Api.ClientsPage => {
  const fitted = Budget.fit({
    items: Array.map(view.clients, (client) => ({ value: client, clipped: 0 })),
    limit: view.clients.length,
    budget: Budget.ResponseByteBudget,
    size: clientSize,
  })

  return { clients: fitted.items, active: view.active, meta: fitted.meta }
}

export const pollingView = (polling: Polling): Api.PollingView => ({
  status: polling.status,
  intervalMillis: Duration.toMillis(polling.interval),
})

/** The frame with at most `limit` series, and their history, within `budget` bytes. */
export const metricsView =
  (bounds: { readonly limit: number; readonly budget?: number | undefined }) => (polled: PolledMetrics) => {
    const { limit, budget = Budget.ResponseByteBudget } = bounds

    return MetricsFrame.match(polled.frame, {
      Empty: (empty): Api.MetricsView => ({
        status: polled.status,
        frame: empty,
        meta: Budget.fit({ items: [], limit, budget, size: viewSize }).meta,
      }),
      Observed: (observed): Api.MetricsView => {
        const sizeOf = (view: MetricView) =>
          viewSize(view) + Option.match(Record.get(observed.history, view.key), { onNone: () => 0, onSome: seriesSize })

        const fitted = Budget.fit({
          items: Array.map(observed.views, (view) => ({ value: view, clipped: 0 })),
          limit,
          budget,
          size: sizeOf,
        })

        const keys = Array.map(fitted.items, (view) => view.key)

        return {
          status: polled.status,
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
  }

/** The frame with every series and its whole history. */
export const completeMetricsView = (polled: PolledMetrics) =>
  Function.pipe(polled, metricsView({ limit: frameViews(polled.frame).length, budget: Number.POSITIVE_INFINITY }))
