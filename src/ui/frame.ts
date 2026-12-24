import type { Theme } from "@efftui/theme/palette.ts"

import { displayText } from "./display-text.ts"

export const frameTitle = (title: string) => displayText(` ${title} `)

export const paneFrame = (theme: Theme, title: string, focused: boolean) =>
  ({
    border: true,
    borderStyle: "single",
    borderColor: focused ? theme.borderActive : theme.border,
    title: frameTitle(title),
    titleColor: focused ? theme.borderActive : theme.textMuted,
  }) as const
