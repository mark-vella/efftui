import * as Data from "effect/Data"
import type * as DateTime from "effect/DateTime"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { ClientId, SampleId } from "@efftui/devtools/domain.ts"
import type { ObservedSnapshot } from "@efftui/devtools/domain.ts"

import { MetricHistory, noHistory, recordSnapshot } from "./history.ts"
import { MetricView, toMetricViews } from "./metric-view.ts"

export const SelectionGeneration = Schema.Int.pipe(Schema.brand("SelectionGeneration"))

export type SelectionGeneration = typeof SelectionGeneration.Type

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
  Empty: { clientId: Schema.OptionFromNullOr(ClientId), selectionGeneration: SelectionGeneration },
  Observed: {
    clientId: ClientId,
    selectionGeneration: SelectionGeneration,
    sampleId: SampleId,
    polledAt: Schema.DateTimeUtc,
    views: Schema.Array(MetricView),
    history: MetricHistory,
  },
})

export type MetricsFrame = typeof MetricsFrame.Type

const Frame = Data.taggedEnum<MetricsFrame>()

export const emptyFrame: {
  (selectionGeneration: SelectionGeneration): (clientId: Option.Option<ClientId>) => MetricsFrame
  (clientId: Option.Option<ClientId>, selectionGeneration: SelectionGeneration): MetricsFrame
} = Function.dual(2, (clientId: Option.Option<ClientId>, selectionGeneration: SelectionGeneration): MetricsFrame =>
  Frame.Empty({ clientId, selectionGeneration }),
)

export const frameClient = MetricsFrame.match({
  Empty: ({ clientId }) => clientId,
  Observed: ({ clientId }) => Option.some(clientId),
})

export const frameViews = MetricsFrame.match({
  Empty: (): ReadonlyArray<MetricView> => [],
  Observed: ({ views }) => views,
})

export const frameHistory = MetricsFrame.match({
  Empty: (): MetricHistory => noHistory,
  Observed: ({ history }) => history,
})

export const framePolledAt = MetricsFrame.match({
  Empty: () => Option.none<DateTime.Utc>(),
  Observed: ({ polledAt }) => Option.some(polledAt),
})

export const observedFrame: {
  (observed: ObservedSnapshot): (frame: MetricsFrame) => MetricsFrame
  (frame: MetricsFrame, observed: ObservedSnapshot): MetricsFrame
} = Function.dual(2, (frame: MetricsFrame, observed: ObservedSnapshot): MetricsFrame =>
  Frame.Observed({
    clientId: observed.clientId,
    selectionGeneration: frame.selectionGeneration,
    sampleId: observed.sampleId,
    polledAt: observed.polledAt,
    views: toMetricViews(observed.snapshot),
    history: recordSnapshot(frameHistory(frame), observed.snapshot, observed.polledAt),
  }),
)
