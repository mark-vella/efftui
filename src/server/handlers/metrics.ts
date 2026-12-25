import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"

import type { ObservedSnapshot } from "@efftui/devtools/domain.ts"
import { MetricsFrame } from "@efftui/metrics/frame.ts"
import { MetricView, toMetricViews } from "@efftui/metrics/metric-view.ts"
import { MetricsPoller, MetricsRequestTimeout, Refreshed } from "@efftui/metrics/poller.ts"
import { statusClient } from "@efftui/metrics/polling.ts"
import type { PolledMetrics } from "@efftui/metrics/polling.ts"
import { Api, ClientNotConnected, RefreshedMetrics, RefreshStalled, UnknownSeries } from "@efftui/server/Api.ts"
import { encodedSize, fit, ResponseByteBudget } from "@efftui/server/budget.ts"
import { DefaultSeriesLimit, metricsView } from "@efftui/server/views.ts"

const viewSize = encodedSize(MetricView)

const recorded = (polled: PolledMetrics, complete: boolean) =>
  RefreshedMetrics.cases.Recorded.make(
    metricsView({
      limit: complete ? Number.MAX_SAFE_INTEGER : DefaultSeriesLimit,
      budget: complete ? Infinity : ResponseByteBudget,
    })(polled),
  )

const unrecorded = (observed: ObservedSnapshot, complete: boolean) => {
  const { clientId, sampleId, polledAt, snapshot } = observed
  const views = toMetricViews(snapshot)

  const fitted = fit({
    items: Array.map(views, (view) => ({ value: view, clipped: 0 })),
    limit: complete ? views.length : DefaultSeriesLimit,
    budget: complete ? Infinity : ResponseByteBudget,
    size: viewSize,
  })

  const result = {
    clientId,
    sampleId,
    polledAt,
    views: fitted.items,
    meta: fitted.meta,
  }

  return RefreshedMetrics.cases.Unrecorded.make(complete ? { ...result, snapshot: observed } : result)
}

const refreshedMetrics = (complete: boolean) =>
  Refreshed.$match({
    Recorded: ({ polled }) => recorded(polled, complete),
    Unrecorded: ({ snapshot }) => unrecorded(snapshot, complete),
  })

export const MetricsHandlers = HttpApiBuilder.group(
  Api,
  "metrics",
  Effect.fn(function* (handlers) {
    const poller = yield* MetricsPoller
    const requestTimeout = yield* MetricsRequestTimeout

    return handlers
      .handle("current", ({ query }) =>
        poller.current.pipe(Effect.map(metricsView({ limit: query.seriesLimit ?? DefaultSeriesLimit }))),
      )
      .handle("history", ({ query }) =>
        poller.current.pipe(
          Effect.flatMap(({ frame }) =>
            MetricsFrame.match(frame, {
              Empty: () => Effect.fail(UnknownSeries.make({ key: query.key })),
              Observed: ({ clientId, selectionGeneration, history }) =>
                Effect.fromOption(Record.get(history, query.key), () => UnknownSeries.make({ key: query.key })).pipe(
                  Effect.map((series) => ({ clientId, selectionGeneration, key: query.key, series })),
                ),
            }),
          ),
        ),
      )
      .handle("refresh", ({ payload, query }) =>
        Effect.gen(function* () {
          const current = yield* poller.current
          const target = Option.orElse(Option.fromUndefinedOr(payload.clientId), () => statusClient(current.status))

          const complete = query.detail === "complete"

          if (Option.isNone(target)) {
            return recorded(current, complete)
          }

          const refreshed = yield* poller.refresh(target.value).pipe(
            complete ? Effect.asSome : Effect.timeoutOption(requestTimeout),
            Effect.catchTag("DevToolsClients.ClientNotConnected", ({ clientId }) =>
              Effect.fail(ClientNotConnected.make({ clientId })),
            ),
          )

          return Option.match(refreshed, {
            onNone: (): RefreshedMetrics | RefreshStalled => RefreshStalled.make({ clientId: target.value }),
            onSome: refreshedMetrics(complete),
          })
        }),
      )
  }),
)
