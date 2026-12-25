import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"

import type { ObservedSnapshot } from "@efftui/devtools/domain.ts"
import { MetricsFrame } from "@efftui/metrics/frame.ts"
import { MetricView, toMetricViews } from "@efftui/metrics/metric-view.ts"
import * as MetricsPoller from "@efftui/metrics/poller.ts"
import { statusClient } from "@efftui/metrics/polling.ts"
import type { PolledMetrics } from "@efftui/metrics/polling.ts"
import * as Api from "@efftui/server/Api.ts"
import * as Budget from "@efftui/server/budget.ts"
import { DefaultSeriesLimit, metricsView } from "@efftui/server/views.ts"

const viewSize = Budget.encodedSize(MetricView)

const recorded = (polled: PolledMetrics, complete: boolean) =>
  Api.RefreshedMetrics.cases.Recorded.make(
    Function.pipe(
      polled,
      metricsView({
        limit: complete ? Number.MAX_SAFE_INTEGER : DefaultSeriesLimit,
        budget: complete ? Infinity : Budget.ResponseByteBudget,
      }),
    ),
  )

const unrecorded = (observed: ObservedSnapshot, complete: boolean) => {
  const { clientId, sampleId, polledAt, snapshot } = observed
  const views = toMetricViews(snapshot)

  const fitted = Budget.fit({
    items: Array.map(views, (view) => ({ value: view, clipped: 0 })),
    limit: complete ? views.length : DefaultSeriesLimit,
    budget: complete ? Infinity : Budget.ResponseByteBudget,
    size: viewSize,
  })

  const result = {
    clientId,
    sampleId,
    polledAt,
    views: fitted.items,
    meta: fitted.meta,
  }

  return Api.RefreshedMetrics.cases.Unrecorded.make(complete ? { ...result, snapshot: observed } : result)
}

const refreshedMetrics = (complete: boolean) =>
  MetricsPoller.Refreshed.$match({
    Recorded: (result) => recorded(result.polled, complete),
    Unrecorded: (result) => unrecorded(result.snapshot, complete),
  })

export const MetricsHandlers = HttpApiBuilder.group(
  Api.Api,
  "metrics",
  Effect.fn(function* (handlers) {
    const poller = yield* MetricsPoller.MetricsPoller
    const requestTimeout = yield* MetricsPoller.MetricsRequestTimeout

    return handlers
      .handle("current", (request) =>
        poller.current.pipe(Effect.map(metricsView({ limit: request.query.seriesLimit ?? DefaultSeriesLimit }))),
      )
      .handle("history", (request) =>
        poller.current.pipe(
          Effect.flatMap((polled) =>
            MetricsFrame.match(polled.frame, {
              Empty: () => Api.UnknownSeries.make({ key: request.query.key }),
              Observed: (observed) =>
                Record.get(observed.history, request.query.key).pipe(
                  Effect.fromOption(() => Api.UnknownSeries.make({ key: request.query.key })),
                  Effect.map((series) => ({
                    clientId: observed.clientId,
                    selectionGeneration: observed.selectionGeneration,
                    key: request.query.key,
                    series,
                  })),
                ),
            }),
          ),
        ),
      )
      .handle("refresh", (request) =>
        Effect.gen(function* () {
          const current = yield* poller.current

          const maybeTarget = Option.fromUndefinedOr(request.payload.clientId).pipe(
            Option.orElse(() => statusClient(current.status)),
          )

          const complete = request.query.detail === "complete"

          if (Option.isNone(maybeTarget)) {
            return recorded(current, complete)
          }

          const maybeRefreshed = yield* poller.refresh(maybeTarget.value).pipe(
            complete ? Effect.asSome : Effect.timeoutOption(requestTimeout),
            Effect.catchTags({
              "DevToolsClients.ClientNotConnected": (notConnected) =>
                Api.ClientNotConnected.make({ clientId: notConnected.clientId }),
            }),
          )

          return Option.match(maybeRefreshed, {
            onNone: (): Api.RefreshedMetrics | Api.RefreshStalled =>
              Api.RefreshStalled.make({ clientId: maybeTarget.value }),
            onSome: refreshedMetrics(complete),
          })
        }),
      )
  }),
)
