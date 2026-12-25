import * as Data from "effect/Data"
import type * as DateTime from "effect/DateTime"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import * as Domain from "@efftui/devtools/domain.ts"

import * as MetricsHistory from "./history.ts"
import { MetricView, toMetricViews } from "./metric-view.ts"

export type SelectionGeneration = typeof SelectionGeneration.Type

export const SelectionGeneration = Schema.Int.pipe(Schema.brand("SelectionGeneration"))

export type MetricsFrame = typeof MetricsFrame.Type

/**
 * What has been observed of the active client's metrics. A frame promises only that the client reported these metrics
 * by `polledAt`; it never claims to answer a particular request.
 *
 * - `Empty`: nothing observed since `clientId` became active or since the last reset. With no active client `clientId`
 *   is none.
 * - `Observed`: the views of the client's snapshot `sampleId`, observed at `polledAt`, and the history of every snapshot
 *   observed from it since it became active or since the last reset, one sample per snapshot.
 *
 * `selectionGeneration` advances every time the active client changes.
 */
export const MetricsFrame = Schema.TaggedUnion({
  Empty: { clientId: Domain.ClientId.pipe(Schema.OptionFromNullOr), selectionGeneration: SelectionGeneration },
  Observed: {
    clientId: Domain.ClientId,
    selectionGeneration: SelectionGeneration,
    sampleId: Domain.SampleId,
    polledAt: Schema.DateTimeUtc,
    views: Schema.Array(MetricView),
    history: MetricsHistory.MetricHistory,
  },
})

const Frame = Data.taggedEnum<MetricsFrame>()

export const emptyFrame: {
  (selectionGeneration: SelectionGeneration): (maybeClientId: Option.Option<Domain.ClientId>) => MetricsFrame
  (maybeClientId: Option.Option<Domain.ClientId>, selectionGeneration: SelectionGeneration): MetricsFrame
} = Function.dual(
  2,
  (maybeClientId: Option.Option<Domain.ClientId>, selectionGeneration: SelectionGeneration): MetricsFrame =>
    Frame.Empty({ clientId: maybeClientId, selectionGeneration }),
)

export const frameClient = MetricsFrame.match({
  Empty: (empty) => empty.clientId,
  Observed: (observed) => Option.some(observed.clientId),
})

export const frameViews: (frame: MetricsFrame) => ReadonlyArray<MetricView> = MetricsFrame.match({
  Empty: () => [],
  Observed: (observed) => observed.views,
})

export const frameHistory: (frame: MetricsFrame) => MetricsHistory.MetricHistory = MetricsFrame.match({
  Empty: () => MetricsHistory.noHistory,
  Observed: (observed) => observed.history,
})

export const framePolledAt = MetricsFrame.match({
  Empty: () => Option.none<DateTime.Utc>(),
  Observed: (observed) => Option.some(observed.polledAt),
})

export const observedFrame: {
  (observed: Domain.ObservedSnapshot): (frame: MetricsFrame) => MetricsFrame
  (frame: MetricsFrame, observed: Domain.ObservedSnapshot): MetricsFrame
} = Function.dual(2, (frame: MetricsFrame, observed: Domain.ObservedSnapshot): MetricsFrame =>
  Frame.Observed({
    clientId: observed.clientId,
    selectionGeneration: frame.selectionGeneration,
    sampleId: observed.sampleId,
    polledAt: observed.polledAt,
    views: toMetricViews(observed.snapshot),
    history: MetricsHistory.recordSnapshot(frameHistory(frame), observed.snapshot, observed.polledAt),
  }),
)
