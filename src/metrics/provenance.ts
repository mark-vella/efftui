import * as Data from "effect/Data"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Function from "effect/Function"
import * as Option from "effect/Option"

import { PollingStatus } from "./polling.ts"
import { clockTime, spanText } from "./text.ts"

export type Freshness = Data.TaggedEnum<{
  Idle: {}
  Paused: {}
  Waiting: {}
  Live: {}
  Stalled: { readonly sinceLastReply: Option.Option<Duration.Duration> }
}>

export const Freshness = Data.taggedEnum<Freshness>()

export const freshness: {
  (polled: {
    readonly lastPoll: Option.Option<DateTime.Utc>
    readonly now: Option.Option<DateTime.Utc>
  }): (status: PollingStatus) => Freshness
  (
    status: PollingStatus,
    polled: { readonly lastPoll: Option.Option<DateTime.Utc>; readonly now: Option.Option<DateTime.Utc> },
  ): Freshness
} = Function.dual(
  2,
  (
    status: PollingStatus,
    polled: { readonly lastPoll: Option.Option<DateTime.Utc>; readonly now: Option.Option<DateTime.Utc> },
  ): Freshness =>
    PollingStatus.match(status, {
      Idle: () => Freshness.Idle(),
      Paused: () => Freshness.Paused(),
      Polling: () => (Option.isSome(polled.lastPoll) ? Freshness.Live() : Freshness.Waiting()),
      Stalled: () =>
        Freshness.Stalled({ sinceLastReply: Option.zipWith(polled.lastPoll, polled.now, DateTime.distance) }),
    }),
)

export const stalledText = (maybeSinceLastReply: Option.Option<Duration.Duration>) =>
  Option.match(maybeSinceLastReply, {
    onNone: () => "no reply yet",
    onSome: (span) => `no reply for ${spanText(span)}`,
  })

export const lastPollText = (maybeLastPoll: Option.Option<DateTime.Utc>) =>
  maybeLastPoll.pipe(
    Option.map((at) => `last poll ${clockTime(at)}`),
    Option.toArray,
  )

export const intervalText = (interval: Duration.Duration) => `every ${Duration.format(interval)}`

export const freshnessText = Freshness.$match({
  Idle: () => Option.some("idle - no active client"),
  Paused: () => Option.none<string>(),
  Waiting: () => Option.some("waiting for the first reply"),
  Live: () => Option.none<string>(),
  Stalled: (stalled) => Option.some(`stalled - ${stalledText(stalled.sinceLastReply)}`),
})
