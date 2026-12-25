import * as Array from "effect/Array"
import * as BigInt from "effect/BigInt"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as String from "effect/String"

import * as ViewWindow from "./ViewWindow.ts"
import type { TimeWindow } from "./ViewWindow.ts"
import type { Cells } from "./bars.ts"

type Tick = {
  readonly cell: number
  readonly label: string
}

const units: Array.NonEmptyReadonlyArray<readonly [bigint, string]> = [
  [1_000_000_000n, "s"],
  [1_000_000n, "ms"],
  [1000n, "µs"],
  [1n, "ns"],
]

const steps = Array.flatMap(Array.range(0, 15), (power) =>
  Array.map([1n, 2n, 5n], (multiple) => multiple * 10n ** BigInt.BigInt(power)),
)

const tickMark = "▏"

const unitOf = (step: bigint) =>
  Function.pipe(
    units,
    Array.findFirst(([size]) => step * 10n >= size),
    Option.getOrElse(() => Array.lastNonEmpty(units)),
  )

const inUnit = (nanos: bigint, size: bigint): string => {
  const whole = BigInt.abs(nanos) / size
  const tenths = size < 10n ? 0n : (BigInt.abs(nanos) % size) / (size / 10n)
  const sign = nanos < 0n ? "-" : ""

  return tenths === 0n ? `${sign}${whole}` : `${sign}${whole}.${tenths}`
}

const ceilDivide = (dividend: bigint, divisor: bigint): bigint =>
  dividend > 0n ? (dividend + divisor - 1n) / divisor : dividend / divisor

const ticksEvery = (
  window: TimeWindow,
  scale: { readonly width: Cells; readonly origin: bigint; readonly step: bigint },
): ReadonlyArray<Tick> => {
  const [size, unit] = unitOf(scale.step)
  const first = ceilDivide(window.start - scale.origin, scale.step)
  const count = ceilDivide(window.end - scale.origin, scale.step) - first

  return count <= 0n
    ? []
    : Array.makeBy(Number(count), (index) => {
        const offset = (first + BigInt.BigInt(index)) * scale.step

        return {
          cell: Number(
            ((scale.origin + offset - window.start) * BigInt.BigInt(scale.width)) / ViewWindow.length(window),
          ),
          label: `${inUnit(offset, size)}${unit}`,
        }
      })
}

const minimumGap = 4

const fits = (ticks: ReadonlyArray<Tick>, stepCells: number) =>
  Array.every(ticks, (tick) => tick.label.length + 2 <= stepCells)

/**
 * A time ruler `width` cells wide over `window`: a tick mark and its offset
 * from `origin` at each round step (1, 2 or 5 of some power of ten
 * nanoseconds), choosing the finest step whose labels do not touch.
 */
export const ruler: {
  (width: Cells, origin: bigint): (window: TimeWindow) => string
  (window: TimeWindow, width: Cells, origin: bigint): string
} = Function.dual(3, (window: TimeWindow, width: Cells, origin: bigint): string => {
  const length = Number(ViewWindow.length(window))

  const maybeTicks = Array.findFirst(steps, (step) => {
    const stepCells = (Number(step) * width) / length

    if (stepCells < minimumGap) {
      return Option.none()
    }

    return Option.liftPredicate(
      ticksEvery(window, { width, origin, step }),
      (shown) => Array.isReadonlyArrayNonEmpty(shown) && fits(shown, stepCells),
    )
  })

  const ticks = Option.getOrElse(maybeTicks, () => [])

  const line = Array.reduce(ticks, "", (drawn, tick) => {
    const label = tick.cell + tickMark.length + tick.label.length > width ? "" : tick.label

    return `${Function.pipe(drawn, String.padEnd(tick.cell))}${tickMark}${label}`
  })

  return Function.pipe(line, String.padEnd(width))
})
