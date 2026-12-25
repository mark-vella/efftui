import * as Effect from "effect/Effect"
import type * as Atom from "effect/reactivity/Atom"
import * as AtomRegistry from "effect/reactivity/AtomRegistry"
import * as Mount from "effect/ui/Mount"

import type * as OpenTui from "@effect/ui-opentui/OpenTui"
import type { Theme } from "@efftui/theme/palette.ts"
import type { InputRenderable } from "@opentui/core"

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
export const dialog = <Msg, R = never>(
  shown: {
    readonly h: OpenTui.H<Msg>
    readonly theme: Theme
    readonly title: string
    readonly width: number
    readonly height: number
    readonly gap: number
  },
  ...content: ReadonlyArray<OpenTui.NoTextInput<Msg, R>>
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

/**
 * Keeps an input's text equal to the text in `atom`, inside the step that changes the atom. A dialog that closes and opens
 * again within one terminal read is not drawn in between, so the next keys go to the input of the previous opening.
 */
export const followText = <A>(followed: {
  readonly name: string
  readonly atom: Atom.Atom<A>
  readonly textOf: (value: A) => string
}) =>
  Mount.make(followed.name, {}, (input: InputRenderable) =>
    AtomRegistry.AtomRegistry.use((registry) =>
      Effect.callback<never>(() => {
        const stop = registry.subscribe(followed.atom, (value) => {
          const text = followed.textOf(value)

          if (input.value !== text) {
            input.value = text
          }
        })

        return Effect.sync(stop)
      }),
    ),
  )
