import * as AsyncResult from "effect/reactivity/AsyncResult"
import * as Atom from "effect/reactivity/Atom"
import * as UiAtom from "effect/ui/UiAtom"

import type { Viewport } from "@efftui/app/scroll.ts"
import { commandKeysAtom } from "@efftui/keymap/command-keys.ts"
import { helpSectionsAtom, whichKeyAtom } from "@efftui/keymap/menus.ts"
import { statusKeysAtom } from "@efftui/keymap/status-keys.ts"
import { themeAtom } from "@efftui/theme/atoms.ts"
import { builtInThemes, defaultThemeId } from "@efftui/theme/catalog.ts"

const paletteAtom = Atom.make((get) =>
  AsyncResult.getOrElse(get(themeAtom), () => builtInThemes[defaultThemeId].palette),
)

/** The colours every component draws with. */
export const Palette = UiAtom.share(paletteAtom, { name: "Palette" })

/** The keys bound to each command. */
export const CommandKeys = UiAtom.share(commandKeysAtom, { name: "CommandKeys" })

/** The keys that work now and the keys of an unfinished sequence, for the status line. */
export const StatusKeys = UiAtom.share(statusKeysAtom, { name: "StatusKeys" })

/** The help's rows. */
export const HelpSections = UiAtom.share(helpSectionsAtom, { name: "HelpSections" })

/** The menu of an unfinished key sequence. */
export const WhichKey = UiAtom.share(whichKeyAtom, { name: "WhichKey" })

export const terminalSizeAtom = Atom.make<Viewport>({ columns: 0, rows: 0 }).pipe(Atom.keepAlive)

export const TerminalSize = UiAtom.share(terminalSizeAtom, { name: "TerminalSize" })
