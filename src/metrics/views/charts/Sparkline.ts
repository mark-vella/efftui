import * as Array from "effect/Array"
import * as Number from "effect/Number"
import * as String from "effect/String"

import { extentOf, stepOf } from "./Scale.ts"
import type { Range } from "./Scale.ts"

const levels = "▁▂▃▄▅▆▇█"

const topLevel = levels.length - 1

const steadyLevel = Math.floor(topLevel / 2)

const levelOf = (range: Range, value: number) =>
  range.high === range.low ? steadyLevel : stepOf(range, value, topLevel)

/**
 * The last `width` values as one row of `▁…█`, newest at the right, scaled from the lowest to the highest of them; a
 * flat series runs at the middle level. A cell left of the oldest value is blank.
 */
export const sparkline = (values: ReadonlyArray<number>, width: number): string => {
  const shown = Array.takeRight(values, Number.max(width, 0))
  const range = extentOf(shown)
  const cells = Array.map(shown, (value) => levels.charAt(levelOf(range, value)))

  return String.padStart(Number.max(width, 0))(Array.join(cells, ""))
}
