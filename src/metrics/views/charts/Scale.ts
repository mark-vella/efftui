import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Order from "effect/Order"

export type Range = {
  readonly low: number
  readonly high: number
}

export const rangeFromZero = (values: ReadonlyArray<number>): Range => ({
  low: Array.reduce(values, 0, (lowest, value) => Number.min(lowest, value)),
  high: Array.reduce(values, 0, (highest, value) => Number.max(highest, value)),
})

export const extentOf = (values: ReadonlyArray<number>): Range =>
  Array.match(values, {
    onEmpty: () => ({ low: 0, high: 0 }),
    onNonEmpty: (some) => ({ low: Array.min(some, Order.Number), high: Array.max(some, Order.Number) }),
  })

/**
 * The step, from 0 to `steps`, nearest to `value` within `range`; 0 when the range is empty. Halving first keeps a range
 * as wide as two finite numbers allow from overflowing.
 */
export const stepOf = (placed: { readonly range: Range; readonly value: number; readonly steps: number }) =>
  placed.range.high === placed.range.low
    ? 0
    : Math.round(
        ((placed.value / 2 - placed.range.low / 2) / (placed.range.high / 2 - placed.range.low / 2)) * placed.steps,
      )

export type Axis = {
  readonly range: Range
  readonly ticks: ReadonlyArray<number>
}

const roundMantissas: Array.NonEmptyReadonlyArray<number> = [1, 2, 5]

const roundStepsNear = (span: number) => {
  const power = Math.floor(Math.log10(span))

  return Array.flatMap(Array.range(power - 1, power + 1), (exponent) =>
    Array.map(roundMantissas, (mantissa) => mantissa * 10 ** exponent),
  )
}

const axisEvery = (range: Range, step: number): Axis => {
  const first = Math.floor(range.low / step)
  const last = Math.ceil(range.high / step)

  return {
    range: { low: first * step, high: last * step },
    ticks: Array.map(Array.range(first, last), (multiple) => multiple * step),
  }
}

const intervalsOf = (axis: Axis) => axis.ticks.length - 1

const extentOfAxis = (axis: Axis) => axis.range.high - axis.range.low

const tightest = Order.combineAll([
  Order.mapInput(Order.Number, extentOfAxis),
  Order.mapInput(Order.flip(Order.Number), intervalsOf),
])

/**
 * `range` widened to the nearest multiples of a round step (1, 2 or 5 times a power of ten), with a tick on each
 * multiple. Of the steps that leave at most four intervals (one per three of `steps` on a tall axis, and never more
 * than `steps`), the one that widens the range least wins. An empty range has one tick. When no round step fits, or
 * the widened range would not be finite, the range keeps its own bounds as its two ticks.
 */
export const roundAxis: {
  (steps: number): (range: Range) => Axis
  (range: Range, steps: number): Axis
} = Function.dual(2, (range: Range, steps: number): Axis => {
  const span = range.high - range.low
  const unwidened = { range, ticks: [range.low, range.high] }

  if (!globalThis.Number.isFinite(span)) {
    return unwidened
  }

  if (span <= 0) {
    return { range, ticks: [range.low] }
  }

  const mostIntervals = Number.max(Number.clamp(steps, { minimum: 1, maximum: 4 }), Math.floor(steps / 3))

  const fits = (axis: Axis) => intervalsOf(axis) <= mostIntervals && globalThis.Number.isFinite(extentOfAxis(axis))

  return Function.pipe(
    roundStepsNear(span),
    Array.map((step) => axisEvery(range, step)),
    Array.filter(fits),
    Array.match({
      onEmpty: () => unwidened,
      onNonEmpty: (axes) => Array.min(axes, tightest),
    }),
  )
})
