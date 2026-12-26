import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as String from "effect/String"

import * as Scale from "./Scale.ts"

const levels = "▁▂▃▄▅▆▇█"

const topLevel = levels.length - 1

const steadyLevel = Math.floor(topLevel / 2)

const levelOf = (range: Scale.Range, value: number) =>
  range.high === range.low ? steadyLevel : Scale.stepOf({ range, value, steps: topLevel })

/**
 * The last `width` values as one row of `▁…█`, newest at the right, scaled from the lowest to the highest of them; a
 * flat series runs at the middle level. A cell left of the oldest value is blank.
 */
export const sparkline: {
  (width: number): (values: ReadonlyArray<number>) => string
  (values: ReadonlyArray<number>, width: number): string
} = Function.dual(2, (values: ReadonlyArray<number>, width: number): string => {
  const shown = Array.takeRight(values, Number.max(width, 0))
  const range = Scale.extentOf(shown)
  const cells = Array.map(shown, (value) => levels.charAt(levelOf(range, value)))

  return Function.pipe(Array.join(cells, ""), String.padStart(Number.max(width, 0)))
})
