import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Option from "effect/Option"

const units = [
  ["days", "d"],
  ["hours", "h"],
  ["minutes", "m"],
] as const

/** The largest whole unit elapsed from `since` to `now`: `42s`, `5m`, `3h`, `2d`. */
export const elapsedSince = (since: DateTime.Utc, now: DateTime.Utc) => {
  const parts = Duration.parts(DateTime.distance(since, DateTime.max(since, now)))

  return Array.findFirst(units, ([unit]) => parts[unit] > 0).pipe(
    Option.match({
      onNone: () => `${parts.seconds}s`,
      onSome: ([unit, suffix]) => `${parts[unit]}${suffix}`,
    }),
  )
}
