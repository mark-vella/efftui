import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import * as AsyncResult from "effect/reactivity/AsyncResult"
import * as Atom from "effect/reactivity/Atom"

import { appRuntime } from "@efftui/app/runtime.ts"

import { OmarchyTheme } from "./OmarchyTheme.ts"
import type { OmarchyCurrent } from "./OmarchyTheme.ts"
import * as Catalog from "./catalog.ts"
import * as Picker from "./picker.ts"

/** The theme Omarchy shows now, following each switch; none without Omarchy. */
export const omarchyAtom = appRuntime.atom(OmarchyTheme.useSync((theme) => theme.current).pipe(Stream.unwrap))

const omarchyNow = Atom.map(omarchyAtom, Function.flow(AsyncResult.value, Option.flatten))

/** Every theme the picker lists, the Omarchy entry included while Omarchy has a theme. */
export const themeEntriesAtom = Atom.map(omarchyNow, Picker.themeEntries)

const paletteOf = (id: Catalog.ThemeId, maybeOmarchy: Option.Option<OmarchyCurrent>) =>
  id === "omarchy"
    ? maybeOmarchy.pipe(
        Option.map((current) => current.palette),
        Option.getOrElse(() => Catalog.builtInThemes[Catalog.defaultThemeId].palette),
      )
    : Catalog.builtInThemes[id].palette

/** Written by the theme picker. */
export const themeChoiceAtom = Atom.make(Picker.choiceOf(Catalog.defaultThemeId)).pipe(Atom.keepAlive)

/**
 * The palette every component draws with: the highlighted theme while the picker is open, else the chosen one. `omarchy`
 * paints Omarchy's current theme, or the default theme without Omarchy.
 */
export const themeAtom = Atom.make((get) => paletteOf(Picker.shownTheme(get(themeChoiceAtom)), get(omarchyNow)))
