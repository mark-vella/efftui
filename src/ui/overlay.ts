import type * as OpenTui from "@effect/ui-opentui/OpenTui"
import type { Theme } from "@efftui/theme/palette.ts"

import { displayText } from "./display-text.ts"
import { frameTitle } from "./frame.ts"

const overlayFrame = (theme: Theme) =>
  ({
    paddingX: 1,
    border: true,
    borderStyle: "rounded",
    borderColor: theme.borderActive,
    backgroundColor: theme.backgroundPanel,
  }) as const

/** A framed dialog in the middle of the screen, above everything but the status line. */
export const dialog = <Msg>(
  shown: {
    readonly h: OpenTui.H<Msg>
    readonly theme: Theme
    readonly title: string
    readonly width: number
    readonly height: number
    readonly gap: number
  },
  ...content: ReadonlyArray<OpenTui.NoTextInput<Msg>>
) => {
  const { h, theme, title, width, height, gap } = shown

  return h.box
    .style({
      position: "absolute",
      top: 0,
      left: 0,
      right: 0,
      bottom: 1,
      zIndex: 100,
      alignItems: "center",
      justifyContent: "center",
    })
    .children(
      h.box
        .style({
          ...overlayFrame(theme),
          width,
          maxWidth: "100%",
          height,
          maxHeight: "100%",
          flexDirection: "column",
          gap,
          title: frameTitle(title),
          titleColor: theme.borderActive,
        })
        .children(...content),
    )
}

/** A framed menu across the bottom of the screen, above everything but the status line. */
export const menu = <Msg>(
  shown: { readonly h: OpenTui.H<Msg>; readonly theme: Theme; readonly title: string },
  ...content: ReadonlyArray<OpenTui.NoTextInput<Msg>>
) => {
  const { h, theme, title } = shown

  return h.box
    .style({
      ...overlayFrame(theme),
      position: "absolute",
      left: 0,
      right: 0,
      bottom: 1,
      zIndex: 100,
      flexDirection: "column",
      title: frameTitle(title),
      titleColor: theme.accent,
    })
    .children(...content)
}

/** The focused text field of a dialog. */
export const dialogInput = <Msg>(shown: {
  readonly h: OpenTui.H<Msg>
  readonly theme: Theme
  readonly placeholder: string
}) => {
  const { h, theme, placeholder } = shown

  return h.input
    .style({
      placeholderColor: theme.textMuted,
      textColor: theme.text,
      focusedTextColor: theme.text,
      backgroundColor: theme.background,
      focusedBackgroundColor: theme.background,
      cursorColor: theme.accent,
    })
    .placeholder(displayText(placeholder))
    .focused(true)
}
