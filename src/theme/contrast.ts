import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Predicate from "effect/Predicate"

import { RGBA } from "@opentui/core"

const linear = (channel: number) => {
  const value = channel / 255

  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

/** A colour's relative luminance as WCAG defines it, from 0 (black) to 1 (white). */
export const luminance = (color: RGBA | string) => {
  const [red, green, blue] = (Predicate.isString(color) ? RGBA.fromHex(color) : color).toInts()

  return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
}

/** The WCAG contrast ratio between two relative luminances. */
export const luminanceContrast: {
  (second: number): (first: number) => number
  (first: number, second: number): number
} = Function.dual(
  2,
  (first: number, second: number) => (Number.max(first, second) + 0.05) / (Number.min(first, second) + 0.05),
)

/** The WCAG contrast ratio between two colours, from 1 (the same) to 21 (black on white). */
export const contrast: {
  (background: RGBA | string): (foreground: RGBA | string) => number
  (foreground: RGBA | string, background: RGBA | string): number
} = Function.dual(2, (foreground: RGBA | string, background: RGBA | string) =>
  luminanceContrast(luminance(foreground), luminance(background)),
)
