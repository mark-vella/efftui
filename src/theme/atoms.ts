import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import * as AsyncResult from "effect/reactivity/AsyncResult"
import * as Atom from "effect/reactivity/Atom"

import { appRuntime } from "@efftui/app/runtime.ts"

import { OmarchyTheme } from "./OmarchyTheme.ts"
import type { OmarchyCurrent } from "./OmarchyTheme.ts"
import { builtInThemes, defaultThemeId } from "./catalog.ts"
import type { ThemeId } from "./catalog.ts"
import { choiceOf, shownTheme, themeEntries } from "./picker.ts"

/** The theme Omarchy shows now, following each switch; none without Omarchy. */
export const omarchyAtom = appRuntime.atom(Stream.unwrap(OmarchyTheme.useSync((theme) => theme.current)))

const omarchyNow = Atom.map(omarchyAtom, (result) => result.pipe(AsyncResult.value, Option.flatten))

/** Every theme the picker lists, the Omarchy entry included while Omarchy has a theme. */
export const themeEntriesAtom = Atom.map(omarchyNow, themeEntries)

const paletteOf = (id: ThemeId, omarchy: Option.Option<OmarchyCurrent>) =>
  id === "omarchy"
    ? omarchy.pipe(
        Option.map((current) => current.palette),
        Option.getOrElse(() => builtInThemes[defaultThemeId].palette),
      )
    : builtInThemes[id].palette

/** Written by the theme picker. */
export const themeChoiceAtom = Atom.make(choiceOf(defaultThemeId)).pipe(Atom.keepAlive)

/**
 * The palette every component draws with: the highlighted theme while the picker is open, else the chosen one. `omarchy`
 * paints Omarchy's current theme, or the default theme without Omarchy.
 */
export const themeAtom = Atom.make((get) => paletteOf(shownTheme(get(themeChoiceAtom)), get(omarchyNow)))
