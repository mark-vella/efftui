import * as Function from "effect/Function"

import type { HexColor, Theme } from "@efftui/theme/palette.ts"

import { displayText } from "./display-text.ts"
import type { DisplayText } from "./display-text.ts"

export const frameTitle = (title: string) => displayText(` ${title} `)

type PaneFrame = {
  readonly border: true
  readonly borderStyle: "single"
  readonly borderColor: HexColor
  readonly title: DisplayText
  readonly titleColor: HexColor
}

export const paneFrame: {
  (title: string, focused: boolean): (theme: Theme) => PaneFrame
  (theme: Theme, title: string, focused: boolean): PaneFrame
} = Function.dual(3, (theme: Theme, title: string, focused: boolean): PaneFrame => ({
  border: true,
  borderStyle: "single",
  borderColor: focused ? theme.borderActive : theme.border,
  title: frameTitle(title),
  titleColor: focused ? theme.borderActive : theme.textMuted,
}))
