import * as Array from "effect/Array"
import * as BigInt from "effect/BigInt"
import * as Duration from "effect/Duration"
import * as Exit from "effect/Exit"
import * as Function from "effect/Function"
import * as Match from "effect/Match"
import * as Option from "effect/Option"

import type { HexColor, Theme } from "@efftui/theme/palette.ts"

import * as DurationBuckets from "./DurationBuckets.ts"
import * as SpanTree from "./SpanTree.ts"

export type Expansion = "collapsed" | "expanded" | "leaf"

export type Outcome = "running" | "lastSeen" | "succeeded" | "failed" | "external"

/** Stands before a row's name, and shows whether the row can open. */
export const expansionMarkers: Record<Expansion, string> = { collapsed: "▸", expanded: "▾", leaf: "·" }

export const outcomeText: Record<Outcome, string> = {
  running: "RUNNING",
  lastSeen: "LAST SEEN",
  succeeded: "OK",
  failed: "FAILED",
  external: "EXTERNAL",
}

export const outcomeColors = (theme: Theme): Record<Outcome, HexColor> => ({
  running: theme.info,
  lastSeen: theme.warning,
  succeeded: theme.success,
  failed: theme.error,
  external: theme.textMuted,
})

const durationUnits = [
  [1_000_000_000, "s"],
  [1_000_000, "ms"],
  [1000, "µs"],
] as const

const unknownDuration = "—"

export const formatNanos = (nanos: number) =>
  Number.isFinite(nanos)
    ? Array.findFirst(durationUnits, ([size]) => Math.abs(nanos) >= size).pipe(
        Option.match({
          onNone: () => `${nanos}ns`,
          onSome: ([size, unit]) => `${(nanos / size).toFixed(2)}${unit}`,
        }),
      )
    : unknownDuration

export const formatDuration = (duration: Duration.Duration) => formatNanos(Number(Duration.toNanosUnsafe(duration)))

const showsAtLeastOne = (amount: number) => amount >= 0.9995

const showsFourDigits = (amount: number) => amount >= 999.5

const shortMagnitude = (nanos: number): string =>
  Function.pipe(
    durationUnits,
    Array.findFirst(([size]) => showsAtLeastOne(nanos / size)),
    Option.match({
      onNone: () => `${Math.round(nanos)}ns`,
      onSome: ([size, unit]) => {
        const amount = nanos / size

        return `${showsFourDigits(amount) ? Math.round(amount) : amount.toPrecision(3)}${unit}`
      },
    }),
  )

export const shortDuration = (nanos: number): string => {
  if (!Number.isFinite(nanos)) {
    return unknownDuration
  }

  return nanos < 0 ? `-${shortMagnitude(-nanos)}` : shortMagnitude(nanos)
}

const onShortGrid = (nanos: number, round: (amount: number) => number) => {
  const step = Math.max(10 ** (Math.floor(Math.log10(Math.abs(nanos))) - 2), 1)

  return round(nanos / step) * step
}

export const shortUpperBound = (wholeNanos: number) => shortDuration(onShortGrid(Math.floor(wholeNanos), Math.ceil))

export const shortLowerBound = (nanos: number) => shortDuration(onShortGrid(nanos, Math.floor))

export const outcomeOf = Match.type<SpanTree.SpanStatus>().pipe(
  Match.withReturnType<Outcome>(),
  Match.tagsExhaustive({
    External: () => "external",
    Running: () => "running",
    LastSeen: () => "lastSeen",
    Ended: (ended) => (Exit.isSuccess(ended.exit) ? "succeeded" : "failed"),
  }),
)

const unendedFor = (startTime: bigint, until: bigint) => `${formatNanos(Number(BigInt.max(until - startTime, 0n)))}+`

export const durationText: {
  (now: bigint): (status: SpanTree.SpanStatus) => string
  (status: SpanTree.SpanStatus, now: bigint): string
} = Function.dual(2, (status: SpanTree.SpanStatus, now: bigint): string =>
  SpanTree.SpanStatus.$match(status, {
    External: () => "",
    Running: (running) => unendedFor(running.startTime, now),
    LastSeen: (lastSeen) => unendedFor(lastSeen.startTime, lastSeen.lastSeenAt),
    Ended: (ended) => formatDuration(ended.duration),
  }),
)

export const estimateText = DurationBuckets.QuantileEstimate.$match({
  AtMost: (atMost) => `≤${shortUpperBound(atMost.nanos)}`,
  Longest: (longest) => shortDuration(longest.nanos),
  Above: (above) => `>${shortLowerBound(above.nanos)}`,
})
