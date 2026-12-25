import * as Array from "effect/Array"
import * as BigInt from "effect/BigInt"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Order from "effect/Order"

/** A stretch of time in nanoseconds, from `start` up to `end`. */
export type Interval = {
  readonly start: bigint
  readonly end: bigint
}

const byStart = Order.mapInput(BigInt.Order, (interval: Interval) => interval.start)

const clippedTo = (within: Interval) => (interval: Interval) =>
  Option.liftPredicate(
    { start: BigInt.max(interval.start, within.start), end: BigInt.min(interval.end, within.end) },
    ({ start, end }) => start < end,
  )

export const unionLength = (intervals: ReadonlyArray<Interval>) =>
  Array.match(Array.sort(intervals, byStart), {
    onEmpty: () => 0n,
    onNonEmpty: (sorted) =>
      Array.reduce(
        sorted,
        { covered: 0n, reach: Array.headNonEmpty(sorted).start },
        ({ covered, reach }, { start, end }) => ({
          covered: end > reach ? covered + end - BigInt.max(start, reach) : covered,
          reach: BigInt.max(reach, end),
        }),
      ).covered,
  })

export const uncovered: {
  (children: ReadonlyArray<Interval>): (span: Interval) => bigint
  (span: Interval, children: ReadonlyArray<Interval>): bigint
} = Function.dual(
  2,
  (span: Interval, children: ReadonlyArray<Interval>): bigint =>
    span.end - span.start - unionLength(Array.getSomes(Array.map(children, clippedTo(span)))),
)
