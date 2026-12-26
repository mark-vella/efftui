import * as Array from "effect/Array"
import * as Number from "effect/Number"

import type * as OpenTui from "@effect/ui-opentui/OpenTui"
import type { Theme } from "@efftui/theme/palette.ts"

import { safeText } from "./text.ts"

export const keyColumnWidth = (rows: ReadonlyArray<{ readonly keys: string }>) =>
  Array.reduce(rows, 0, (widest, row) => Number.max(widest, row.keys.length)) + 2

/** One row of a menu: the keys, then what they do. */
export const keyRow = <Msg>(row: {
  readonly h: OpenTui.H<Msg>
  readonly theme: Theme
  readonly keys: string
  readonly label: string
  readonly keyWidth: number
  readonly opensMenu: boolean
}) => {
  const { h, theme, keys, label, keyWidth, opensMenu } = row

  return h.box
    .style({ height: 1, flexDirection: "row" })
    .children(
      h.box
        .style({ width: keyWidth, flexShrink: 0 })
        .children(safeText(h, { wrapMode: "none", fg: theme.accent }, keys)),
      safeText(h, { wrapMode: "none", truncate: true, fg: opensMenu ? theme.primary : theme.text }, label),
    )
}
