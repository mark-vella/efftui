import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"

import { run } from "@efftui/metrics/Run.ts"
import type { Row } from "@efftui/metrics/Run.ts"
import * as DisplayText from "@efftui/ui/display-text.ts"

export type Bar = {
  readonly label: string
  readonly value: number
  readonly valueText: string
}

const eighthsPerCell = 8

const leftEighthBlocks = "▏▎▍▌▋▊▉"

const widestOf = (texts: ReadonlyArray<string>) =>
  Array.reduce(texts, 0, (widest, text) => Number.max(widest, DisplayText.cellWidth(text)))

export const fitted: {
  (width: number): (text: string) => string
  (text: string, width: number): string
} = Function.dual(2, (text: string, width: number): string =>
  Function.pipe(text, DisplayText.displayText, DisplayText.endEllipsis(width)),
)

const barText = (eighths: number) =>
  `${"█".repeat(Math.floor(eighths / eighthsPerCell))}${leftEighthBlocks.charAt((eighths % eighthsPerCell) - 1)}`

const eighthsOf = (value: number, scale: { readonly largest: number; readonly cells: number }) =>
  value > 0 && scale.largest > 0 ? Number.max(Math.round((value / scale.largest) * scale.cells * eighthsPerCell), 1) : 0

export type BarLabels = "cut" | "whole"

const valueWidthOf = (bars: ReadonlyArray<Bar>, columns: number) =>
  Function.pipe(
    bars,
    Array.map((bar) => bar.valueText),
    widestOf,
    Number.min(Math.floor(columns / 3)),
  )

const labelRoom = (bars: ReadonlyArray<Bar>, columns: number, labels: BarLabels) =>
  labels === "cut" ? Math.floor(columns / 3) : Number.max(columns - valueWidthOf(bars, columns) - 3, 1)

const widestLabel = Function.flow(
  Array.map((bar: Bar) => DisplayText.displayText(bar.label)),
  widestOf,
)

export const wholeLabelsFit: {
  (columns: number): (bars: ReadonlyArray<Bar>) => boolean
  (bars: ReadonlyArray<Bar>, columns: number): boolean
} = Function.dual(
  2,
  (bars: ReadonlyArray<Bar>, columns: number): boolean => widestLabel(bars) <= labelRoom(bars, columns, "whole"),
)

/**
 * Horizontal bars, one row each and `columns` wide: the label, a bar in eighth blocks relative to the largest value,
 * and the value text right-aligned (cut to a third of the width). A label is cut to a third of the width, or with
 * `whole` labels gets all but one cell of the bar.
 */
export const barChart: {
  (columns: number, labels: BarLabels): (bars: ReadonlyArray<Bar>) => ReadonlyArray<Row>
  (bars: ReadonlyArray<Bar>, columns: number, labels: BarLabels): ReadonlyArray<Row>
} = Function.dual(3, (bars: ReadonlyArray<Bar>, columns: number, labels: BarLabels): ReadonlyArray<Row> => {
  const labelWidth = Number.min(widestLabel(bars), labelRoom(bars, columns, labels))
  const valueWidth = valueWidthOf(bars, columns)
  const barCells = Number.max(columns - labelWidth - valueWidth - 2, 1)
  const largest = Array.reduce(bars, 0, (most, bar) => Number.max(most, bar.value))

  return Array.map(bars, (bar) => {
    const drawn = barText(eighthsOf(bar.value, { largest, cells: barCells }))

    return [
      run(`${Function.pipe(bar.label, fitted(labelWidth), DisplayText.padEndToCells(labelWidth))} `, "text"),
      run(drawn, "bar"),
      run(" ".repeat(barCells - drawn.length + 1), "muted"),
      run(Function.pipe(bar.valueText, fitted(valueWidth), DisplayText.padStartToCells(valueWidth)), "text"),
    ]
  })
})
