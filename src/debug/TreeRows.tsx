import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"

import { SafeSpan, SafeText } from "@efftui/ui/SafeText.tsx"
import { displayText, endEllipsis, firstLine, padEndToCells } from "@efftui/ui/display-text.ts"
import { useTheme } from "@efftui/ui/use-theme.ts"
import type { BoxRenderable } from "@opentui/core"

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

  return padEndToCells(
    `${lead}${endEllipsis(displayText(row.node.label), Number.max(cells - lead.length - 1, 0))}`,
    cells,
  )
})

const isInterrupting = (row: TreeRow) =>
  Option.exists(Option.liftPredicate(row.node.subject, NodeSubject.guards.Fiber), ({ fiber }) => fiber.interrupted)

const Row = ({
  row,
  selected,
  cells,
}: {
  readonly row: TreeRow
  readonly selected: boolean
  readonly cells: number
}) => {
  const theme = useTheme()
  const tone = !selected && isInterrupting(row) ? theme.warning : theme.text

  return (
    <box height={1} flexShrink={0} flexDirection="row" backgroundColor={selected ? theme.selection : theme.background}>
      <SafeText wrapMode="none" truncate fg={tone}>
        {labelColumn(row, cells)}
        <SafeSpan fg={selected ? theme.text : theme.textMuted}>{firstLine(row.node.detail)}</SafeSpan>
      </SafeText>
    </box>
  )
}

export const TreeRows = ({
  rows,
  cursor,
  columns,
  onResize,
}: {
  readonly rows: ReadonlyArray<TreeRow>
  readonly cursor: number
  readonly columns: number
  readonly onResize: (rows: number) => void
}) => (
  <box
    flexGrow={1}
    flexDirection="column"
    overflow="hidden"
    onSizeChange={function (this: BoxRenderable) {
      onResize(this.height)
    }}
  >
    {rows.map((row, index) => (
      <Row key={row.node.key} row={row} selected={index === cursor} cells={labelCells(columns)} />
    ))}
  </box>
)
