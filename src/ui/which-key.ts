import * as Array from "effect/Array"

import type * as OpenTui from "@effect/ui-opentui/OpenTui"
import type { WhichKeyMenu } from "@efftui/keymap/menus.ts"
import type { Theme } from "@efftui/theme/palette.ts"

import { keyColumnWidth, keyRow } from "./key-row.ts"
import { menu } from "./overlay.ts"

/** The keys that continue the sequence typed so far. */
export const whichKeyPanel = <Msg>(shown: {
  readonly h: OpenTui.H<Msg>
  readonly theme: Theme
  readonly menu: WhichKeyMenu
}) => {
  const { h, theme } = shown
  const { pendingKeys, entries } = shown.menu
  const keyWidth = keyColumnWidth(entries)

  return menu(
    { h, theme, title: pendingKeys },
    ...Array.map(entries, (entry) => keyRow({ h, theme, keyWidth, ...entry })),
  )
}
