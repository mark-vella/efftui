import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Mount from "effect/ui/Mount"

import type * as OpenTui from "@effect/ui-opentui/OpenTui"
import type { Theme } from "@efftui/theme/palette.ts"
import * as DisplayText from "@efftui/ui/display-text.ts"
import { Measure } from "@efftui/ui/measured.ts"
import { safeText } from "@efftui/ui/text.ts"

import { PanelMessage } from "./panel.ts"
import { NodeSubject } from "./tree.ts"
import type { TreeRow } from "./tree.ts"

const labelShare = 0.45

const fewestLabelCells = 12

export const labelCells = (columns: number) => Math.floor(columns * labelShare)

const glyph = (row: TreeRow) => {
  if (!row.expandable) {
    return " "
  }

  return row.expanded ? "▾" : "▸"
}

const indentOf = (depth: number, cells: number) => {
  const most = Number.max(Math.floor((cells - fewestLabelCells) / 2), 0)

  if (depth <= most) {
    return "  ".repeat(depth)
  }

  const marker = `›${depth} `

  return `${"  ".repeat(Number.max(most - Math.ceil(marker.length / 2), 0))}${marker}`
}

export const labelColumn: {
  (cells: number): (row: TreeRow) => string
  (row: TreeRow, cells: number): string
} = Function.dual(2, (row: TreeRow, cells: number): string => {
  const lead = `${indentOf(row.depth, cells)}${glyph(row)} `

  const label = Function.pipe(
    row.node.label,
    DisplayText.displayText,
    DisplayText.endEllipsis(Number.max(cells - lead.length - 1, 0)),
  )

  return DisplayText.padEndToCells(`${lead}${label}`, cells)
})

const isInterrupting = (row: TreeRow) =>
  Function.pipe(
    row.node.subject,
    Option.liftPredicate(NodeSubject.guards.Fiber),
    Option.exists((subject) => subject.fiber.interrupted),
  )

const treeRow = <Msg>(
  h: OpenTui.H<Msg>,
  theme: Theme,
  shown: { readonly row: TreeRow; readonly selected: boolean; readonly cells: number },
) => {
  const { row, selected, cells } = shown

  return h.box
    .key(row.node.key)
    .style({
      height: 1,
      flexShrink: 0,
      flexDirection: "row",
      backgroundColor: selected ? theme.selection : theme.background,
    })
    .children(
      safeText(
        h,
        { wrapMode: "none", truncate: true, fg: !selected && isInterrupting(row) ? theme.warning : theme.text },
        labelColumn(row, cells),
        { text: DisplayText.firstLine(row.node.detail), fg: selected ? theme.text : theme.textMuted },
      ),
    )
}

/** The rows of a debug pane's tree that fit. It reports how many do. */
export const treeRows = <Msg>(shown: {
  readonly h: OpenTui.H<Msg | PanelMessage>
  readonly theme: Theme
  readonly rows: ReadonlyArray<TreeRow>
  readonly cursor: number
  readonly columns: number
}) => {
  const { h, theme, rows, cursor, columns } = shown

  return h.box
    .style({ flexGrow: 1, flexDirection: "column", overflow: "hidden" })
    .onMount(Measure().pipe(Mount.map((size) => PanelMessage.ResizedTree({ rows: size.rows }))))
    .children(
      Array.map(rows, (row, index) =>
        treeRow(h, theme, { row, selected: index === cursor, cells: labelCells(columns) }),
      ),
    )
}
