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
  (lastPoll: Option.Option<DateTime.Utc>, now: Option.Option<DateTime.Utc>): (status: PollingStatus) => Freshness
  (status: PollingStatus, lastPoll: Option.Option<DateTime.Utc>, now: Option.Option<DateTime.Utc>): Freshness
} = Function.dual(
  3,
  (status: PollingStatus, lastPoll: Option.Option<DateTime.Utc>, now: Option.Option<DateTime.Utc>): Freshness =>
    PollingStatus.match(status, {
      Idle: (): Freshness => Freshness.Idle(),
      Paused: (): Freshness => Freshness.Paused(),
      Polling: (): Freshness => (Option.isSome(lastPoll) ? Freshness.Live() : Freshness.Waiting()),
      Stalled: (): Freshness => Freshness.Stalled({ sinceLastReply: Option.zipWith(lastPoll, now, DateTime.distance) }),
    }),
)

export const stalledText = (sinceLastReply: Option.Option<Duration.Duration>) =>
  Option.match(sinceLastReply, {
    onNone: () => "no reply yet",
    onSome: (span) => `no reply for ${spanText(span)}`,
  })

export const lastPollText = (lastPoll: Option.Option<DateTime.Utc>) =>
  lastPoll.pipe(
    Option.map((at) => `last poll ${clockTime(at)}`),
    Option.toArray,
  )

export const intervalText = (interval: Duration.Duration) => `every ${Duration.format(interval)}`

export const freshnessText = Freshness.$match({
  Idle: () => Option.some("idle - no active client"),
  Paused: () => Option.none<string>(),
  Waiting: () => Option.some("waiting for the first reply"),
  Live: () => Option.none<string>(),
  Stalled: ({ sinceLastReply }) => Option.some(`stalled - ${stalledText(sinceLastReply)}`),
})
