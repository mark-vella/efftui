import * as Array from "effect/Array"
import * as Number from "effect/Number"

import { run } from "@efftui/metrics/Run.ts"
import type { Row } from "@efftui/metrics/Run.ts"
import { cellWidth, displayText, endEllipsis, padEndToCells, padStartToCells } from "@efftui/ui/display-text.ts"

export type Bar = {
  readonly label: string
  readonly value: number
  readonly valueText: string
}

const eighthsPerCell = 8

const leftEighthBlocks = "▏▎▍▌▋▊▉"

const widestOf = (texts: ReadonlyArray<string>) =>
  Array.reduce(texts, 0, (widest, text) => Number.max(widest, cellWidth(text)))

export const fitted = (text: string, width: number) => endEllipsis(displayText(text), width)

const barText = (eighths: number) =>
  `${"█".repeat(Math.floor(eighths / eighthsPerCell))}${leftEighthBlocks.charAt((eighths % eighthsPerCell) - 1)}`

const eighthsOf = (value: number, largest: number, cells: number) =>
  value > 0 && largest > 0 ? Number.max(Math.round((value / largest) * cells * eighthsPerCell), 1) : 0

export type BarLabels = "cut" | "whole"

const valueWidthOf = (bars: ReadonlyArray<Bar>, columns: number) =>
  Number.min(widestOf(Array.map(bars, (bar) => bar.valueText)), Math.floor(columns / 3))

const labelRoom = (bars: ReadonlyArray<Bar>, columns: number, labels: BarLabels) =>
  labels === "cut" ? Math.floor(columns / 3) : Number.max(columns - valueWidthOf(bars, columns) - 3, 1)

const widestLabel = (bars: ReadonlyArray<Bar>) => widestOf(Array.map(bars, (bar) => displayText(bar.label)))

export const wholeLabelsFit = (bars: ReadonlyArray<Bar>, columns: number) =>
  widestLabel(bars) <= labelRoom(bars, columns, "whole")

/**
 * Horizontal bars, one row each and `columns` wide: the label, a bar in eighth blocks relative to the largest value,
 * and the value text right-aligned (cut to a third of the width). A label is cut to a third of the width, or with
 * `whole` labels gets all but one cell of the bar.
 */
export const barChart = (bars: ReadonlyArray<Bar>, columns: number, labels: BarLabels = "cut"): ReadonlyArray<Row> => {
  const labelWidth = Number.min(widestLabel(bars), labelRoom(bars, columns, labels))
  const valueWidth = valueWidthOf(bars, columns)
  const barCells = Number.max(columns - labelWidth - valueWidth - 2, 1)
  const largest = Array.reduce(bars, 0, (most, bar) => Number.max(most, bar.value))

  return Array.map(bars, (bar) => {
    const drawn = barText(eighthsOf(bar.value, largest, barCells))

    return [
      run(`${padEndToCells(fitted(bar.label, labelWidth), labelWidth)} `, "text"),
      run(drawn, "bar"),
      run(" ".repeat(barCells - drawn.length + 1), "muted"),
      run(padStartToCells(fitted(bar.valueText, valueWidth), valueWidth), "text"),
    ]
  })
}
