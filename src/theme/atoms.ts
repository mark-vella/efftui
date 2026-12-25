import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import * as AsyncResult from "effect/reactivity/AsyncResult"
import * as Atom from "effect/reactivity/Atom"

import { appRuntime } from "@efftui/app/runtime.ts"
import { createActorAtoms } from "@xstate/effect/atom"

import { OmarchyTheme } from "./OmarchyTheme.ts"
import type { OmarchyCurrent } from "./OmarchyTheme.ts"
import { builtInThemes, defaultThemeId } from "./catalog.ts"
import type { ThemeId } from "./catalog.ts"
import { themeMachine } from "./machine.ts"
import { pickerView, shownTheme, themeEntries } from "./picker.ts"

export const themes = createActorAtoms(appRuntime, themeMachine)

/** The theme Omarchy shows now, following each switch; none without Omarchy. */
export const omarchyAtom = appRuntime.atom(Stream.unwrap(OmarchyTheme.useSync(({ current }) => current)))

const omarchyNow = Atom.map(omarchyAtom, (result) => result.pipe(AsyncResult.value, Option.flatten))

/** Every theme the picker lists, the Omarchy entry included while Omarchy has a theme. */
export const themeEntriesAtom = Atom.map(omarchyNow, themeEntries)

const paletteOf = (id: ThemeId, omarchy: Option.Option<OmarchyCurrent>) =>
  id === "omarchy"
    ? omarchy.pipe(
        Option.map(({ palette }) => palette),
        Option.getOrElse(() => builtInThemes[defaultThemeId].palette),
      )
    : builtInThemes[id].palette

/**
 * The palette every component draws with: the highlighted theme while the picker is open, else the chosen one. `omarchy`
 * paints Omarchy's current theme, or the default theme without Omarchy.
 */
export const themeAtom = Atom.make((get) =>
  AsyncResult.map(get(themes.snapshot), ({ context }) =>
    paletteOf(shownTheme(context.selected, context.picking), get(omarchyNow)),
  ),
)

export const themePickerAtom = Atom.make((get) =>
  AsyncResult.map(get(themes.snapshot), ({ context }) =>
    Option.map(context.picking, (picking) => pickerView(get(themeEntriesAtom), context.selected, picking)),
  ),
)
