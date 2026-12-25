import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Function from "effect/Function"
import * as Option from "effect/Option"

const units = [
  ["days", "d"],
  ["hours", "h"],
  ["minutes", "m"],
] as const

/** The largest whole unit elapsed from `since` to `now`: `42s`, `5m`, `3h`, `2d`. */
export const elapsedSince: {
  (now: DateTime.Utc): (since: DateTime.Utc) => string
  (since: DateTime.Utc, now: DateTime.Utc): string
} = Function.dual(2, (since: DateTime.Utc, now: DateTime.Utc): string => {
  const parts = since.pipe(DateTime.distance(DateTime.max(since, now)), Duration.parts)

  return Array.findFirst(units, ([unit]) => parts[unit] > 0).pipe(
    Option.match({
      onNone: () => `${parts.seconds}s`,
      onSome: ([unit, suffix]) => `${parts[unit]}${suffix}`,
    }),
  )
})
