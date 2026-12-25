import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Predicate from "effect/Predicate"
import * as Record from "effect/Record"
import * as Struct from "effect/Struct"

import { RGBA, rgbToHex } from "@opentui/core"

import * as Contrast from "./contrast.ts"
import { HexColor } from "./palette.ts"
import type { Theme } from "./palette.ts"

const textSlots = [
  "text",
  "textMuted",
  "borderActive",
  "primary",
  "accent",
  "info",
  "success",
  "warning",
  "error",
] as const satisfies ReadonlyArray<keyof Theme>

const minimumContrast = 4.5

const minimumSelectionContrast = 1.25

const minimumBorderContrast = 1.5

const minimumFocusContrast = 2

const backgroundsOf = (theme: Theme) => [theme.background, theme.backgroundPanel, theme.selection] as const

const lightnessSteps = 1000

type Hsl = readonly [hue: number, saturation: number, lightness: number]

const toHsl = (color: HexColor): Hsl => {
  const { r: red, g: green, b: blue } = RGBA.fromHex(color)
  const max = Number.max(red, Number.max(green, blue))
  const min = Number.min(red, Number.min(green, blue))
  const lightness = (max + min) / 2
  const chroma = max - min

  if (chroma === 0) {
    return [0, 0, lightness]
  }

  const saturation = (max - lightness) / Number.min(lightness, 1 - lightness)

  if (max === red) {
    return [((green - blue) / chroma + (green < blue ? 6 : 0)) / 6, saturation, lightness]
  }

  if (max === green) {
    return [((blue - red) / chroma + 2) / 6, saturation, lightness]
  }

  return [((red - green) / chroma + 4) / 6, saturation, lightness]
}

const fromHsl = ([hue, saturation, lightness]: Hsl): RGBA => {
  const amount = saturation * Number.min(lightness, 1 - lightness)

  const channel = (offset: number) => {
    const position = (offset + hue * 12) % 12

    return lightness - amount * Number.max(-1, Number.min(position - 3, Number.min(9 - position, 1)))
  }

  return RGBA.fromValues(channel(0), channel(8), channel(4))
}

const standsOut = (minimum: number, backgrounds: ReadonlyArray<HexColor>) => {
  const under = Array.map(backgrounds, Contrast.luminance)

  return (color: RGBA | string) => {
    const over = Contrast.luminance(color)

    return Array.every(under, (background) => Contrast.luminanceContrast(over, background) >= minimum)
  }
}

/** Whether a colour reads at 4.5:1 or more on every one of `backgrounds`. */
export const readsOn = (backgrounds: ReadonlyArray<HexColor>) => standsOut(minimumContrast, backgrounds)

const shiftLightness = (color: HexColor, target: number, passes: (color: RGBA | string) => boolean) => {
  if (passes(color)) {
    return Option.some(color)
  }

  const [hue, saturation, lightness] = toHsl(color)

  return Array.findFirst(Array.range(1, lightnessSteps), (step) =>
    Option.liftPredicate(
      fromHsl([hue, saturation, lightness + ((target - lightness) * step) / lightnessSteps]),
      passes,
    ),
  ).pipe(Option.map((moved) => HexColor.make(rgbToHex(moved))))
}

const white = HexColor.make("#ffffff")

const black = HexColor.make("#000000")

const worstContrastOn = (backgrounds: Array.NonEmptyReadonlyArray<HexColor>) => (color: HexColor) =>
  Function.pipe(
    backgrounds,
    Array.map((background) => Contrast.contrast(color, background)),
    Array.min(Order.Number),
  )

/**
 * `theme` made visible, then legible. The selection is moved until it stands out at 1.25:1 from the background and the
 * panel, and the border until it stands out at 1.5:1 from the background and the panel. Then every text colour that
 * reads under 4.5:1 on the background, the panel or that selection is moved until it reads on all three. A colour moves
 * only in HSL lightness, by the smallest step that passes, away from the background: towards white on a dark
 * background, towards black on a light one. Hue and saturation stay. A colour that already passes is kept as it is;
 * one that no lightness can save becomes the theme's text colour if that passes, else whichever of white and black comes
 * closest. Last, a border that stands out under 2:1 from the focused border moves towards the background, by the
 * smallest step that keeps its 1.5:1 and reaches 2:1.
 */
export const legible = (theme: Theme): Theme => {
  const awayFromBackground =
    Contrast.contrast(theme.background, white) > Contrast.contrast(theme.background, black) ? 1 : 0

  const towardsBackground = 1 - awayFromBackground

  const nudge = (color: HexColor, minimum: number, backgrounds: Array.NonEmptyReadonlyArray<HexColor>) => {
    const passes = standsOut(minimum, backgrounds)

    return shiftLightness(color, awayFromBackground, passes).pipe(
      Option.orElse(() => Option.liftPredicate(theme.text, passes)),
      Option.getOrElse(() => Array.max([white, black], Order.mapInput(Order.Number, worstContrastOn(backgrounds)))),
    )
  }

  const panels = [theme.background, theme.backgroundPanel] as const
  const framed = standsOut(minimumBorderContrast, panels)

  const selection = nudge(theme.selection, minimumSelectionContrast, panels)

  const text = Record.map(Struct.pick(theme, textSlots), (color) =>
    nudge(color, minimumContrast, [theme.background, theme.backgroundPanel, selection]),
  )

  const framedBorder = nudge(theme.border, minimumBorderContrast, panels)
  const apartFromFocused = standsOut(minimumFocusContrast, [text.borderActive])

  const border = shiftLightness(framedBorder, towardsBackground, Predicate.and(framed, apartFromFocused)).pipe(
    Option.getOrElse(() => framedBorder),
  )

  return { ...theme, selection, border, ...text }
}

/** How many pairs of a text colour and a background read under 4.5:1. */
export const illegiblePairCount = (theme: Theme) =>
  Function.pipe(
    textSlots,
    Array.map((slot) =>
      Array.countBy(backgroundsOf(theme), (background) => Contrast.contrast(theme[slot], background) < minimumContrast),
    ),
    Number.sumAll,
  )
