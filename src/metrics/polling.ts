import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { ClientId } from "@efftui/devtools/domain.ts"

import { MetricsFrame } from "./frame.ts"

export type PollingStatus = typeof PollingStatus.Type

/**
 * - `Idle`: no client is active, so nothing is polled.
 * - `Polling`: the active client is polled.
 * - `Stalled`: the active client has left a request unanswered for longer than `MetricsRequestTimeout`. Polling waits
 *   for that reply instead of sending another request, and is `Polling` again at the client's next snapshot.
 * - `Paused`: `pause` or `reset` stopped polling the active client; `resume` restarts it.
 */
export const PollingStatus = Schema.TaggedUnion({
  Idle: {},
  Polling: { clientId: ClientId },
  Stalled: { clientId: ClientId },
  Paused: { clientId: ClientId },
})

export type PolledMetrics = typeof PolledMetrics.Type

export const PolledMetrics = Schema.Struct({ status: PollingStatus, frame: MetricsFrame })

/** The active client the status is about: none when `Idle`. */
export const statusClient = PollingStatus.match({
  Idle: () => Option.none<ClientId>(),
  Polling: (polling) => Option.some(polling.clientId),
  Stalled: (stalled) => Option.some(stalled.clientId),
  Paused: (paused) => Option.some(paused.clientId),
})
