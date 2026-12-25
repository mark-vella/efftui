import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Record from "effect/Record"

import { contrast, luminance } from "@efftui/theme/contrast.ts"
import type { Theme } from "@efftui/theme/palette.ts"
import { RGBA, rgbToHex, TextAttributes } from "@opentui/core"

import type { BoxFill } from "./FlameLayout.ts"

type Ink = {
  readonly fg: string
  readonly bg: string
  readonly mark: string
  readonly attributes: number
}

const tint = (color: string, background: string, amount: number) => {
  const [red, green, blue] = RGBA.fromHex(color).toInts()
  const [underRed, underGreen, underBlue] = RGBA.fromHex(background).toInts()
  const channel = (over: number, under: number) => Math.round(amount * over + (1 - amount) * under)

  return rgbToHex(RGBA.fromInts(channel(red, underRed), channel(green, underGreen), channel(blue, underBlue)))
}

const readableContrast = 4.5

const tintSteps = 50

const readableTint = (theme: Theme, color: string, preferred: number) =>
  Option.getOrElse(
    Array.findFirst(
      Array.map(Array.range(0, Math.round(preferred * tintSteps)), (step) =>
        tint(color, theme.background, preferred - step / tintSteps),
      ),
      (fill) => contrast(theme.text, fill) >= readableContrast,
    ),
    () => theme.background,
  )

const markContrast = 3

const plain = TextAttributes.NONE

const readableMark = (theme: Theme, ink: Omit<Ink, "mark">) =>
  Option.getOrElse(
    Array.findFirst(
      Array.map(Array.range(0, tintSteps), (step) => tint(theme.error, ink.fg, 1 - step / tintSteps)),
      (mark) => contrast(mark, ink.bg) >= markContrast,
    ),
    () => ink.fg,
  )

export const flameInks: (theme: Theme) => Record<BoxFill, Ink> = Function.memoize((theme: Theme) => {
  const light = luminance(theme.background) > 0.5

  const inks: Record<BoxFill, Omit<Ink, "mark">> = {
    frame: { fg: theme.text, bg: readableTint(theme, theme.warning, light ? 0.3 : 0.35), attributes: plain },
    box: { fg: theme.text, bg: readableTint(theme, theme.info, light ? 0.25 : 0.32), attributes: plain },
    failed: { fg: theme.text, bg: readableTint(theme, theme.error, light ? 0.3 : 0.38), attributes: plain },
    selected: {
      fg: light ? theme.background : theme.text,
      bg: light ? theme.accent : theme.selection,
      attributes: TextAttributes.BOLD,
    },
    aboveZoom: { fg: theme.textMuted, bg: theme.backgroundPanel, attributes: plain },
    gap: { fg: theme.text, bg: theme.background, attributes: plain },
  }

  return Record.map(inks, (ink) => ({ ...ink, mark: readableMark(theme, ink) }))
})
