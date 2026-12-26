import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as String from "effect/String"

import * as Run from "@efftui/metrics/Run.ts"

import * as Scale from "./Scale.ts"

export type Line = {
  readonly values: ReadonlyArray<number>
  readonly ink: Run.Ink
}

export type ChartSize = {
  readonly columns: number
  readonly rows: number
}

type Stroke = {
  readonly column: number
  readonly level: number
  readonly glyph: string
}

const between = (from: number, to: number) =>
  Array.filter(Array.range(Number.min(from, to), Number.max(from, to)), (level) => level !== from && level !== to)

const strokesBetween = (
  column: number,
  levels: { readonly from: number; readonly to: number },
): ReadonlyArray<Stroke> => {
  if (levels.from === levels.to) {
    return [{ column, level: levels.from, glyph: "─" }]
  }

  const [leaving, arriving] = levels.to > levels.from ? ["╯", "╭"] : ["╮", "╰"]

  return [
    { column, level: levels.from, glyph: leaving },
    ...Array.map(between(levels.from, levels.to), (level) => ({ column, level, glyph: "│" })),
    { column, level: levels.to, glyph: arriving },
  ]
}

const strokesOf = (levels: ReadonlyArray<number>, plotColumns: number): ReadonlyArray<Stroke> => {
  if (levels.length === 1) {
    return Array.map(levels, (level) => ({ column: plotColumns - 1, level, glyph: "─" }))
  }

  const firstColumn = plotColumns - (levels.length - 1)

  return Function.pipe(
    Array.window(levels, 2),
    Array.flatMap(([from, to], index) => strokesBetween(firstColumn + index, { from, to })),
  )
}

const labelWidth = (labels: ReadonlyMap<number, string>) =>
  Function.pipe(
    labels.values(),
    Array.fromIterable,
    Array.reduce(0, (widest, text) => Number.max(widest, text.length)),
  )

const strokeKey = (column: number, level: number) => `${column}:${level}`

export type Plot = {
  readonly rows: ReadonlyArray<Run.Row>
  readonly labelColumns: number
  readonly plotColumns: number
  readonly drawnPerLine: ReadonlyArray<number>
}

const noPlot = (lines: ReadonlyArray<Line>): Plot => ({
  rows: [],
  labelColumns: 0,
  plotColumns: 0,
  drawnPerLine: Array.map(lines, () => 0),
})

/**
 * An asciigraph-style line chart `size.columns` wide and `size.rows` high: y-axis labels on the rows of round values,
 * each in the format `formatFor` gives for all the ticks, then one column per step between two values drawn with
 * `─ ╭ ╮ ╰ ╯ │`, newest at the right.
 * The y-axis runs from zero (or the lowest value below it) to the highest value, widened to a round step (see
 * `roundAxis`). Where two lines cross, the later one is drawn. A chart under two rows, or with no values, has no rows.
 */
export const lineChart: {
  (
    size: ChartSize,
    formatFor: (ticks: ReadonlyArray<number>) => (tick: number) => string,
  ): (lines: ReadonlyArray<Line>) => Plot
  (
    lines: ReadonlyArray<Line>,
    size: ChartSize,
    formatFor: (ticks: ReadonlyArray<number>) => (tick: number) => string,
  ): Plot
} = Function.dual(
  3,
  (
    lines: ReadonlyArray<Line>,
    size: ChartSize,
    formatFor: (ticks: ReadonlyArray<number>) => (tick: number) => string,
  ): Plot => {
    const topLevel = size.rows - 1
    const allValues = Array.flatMap(lines, (line) => line.values)

    if (topLevel < 1 || Array.isReadonlyArrayEmpty(allValues)) {
      return noPlot(lines)
    }

    const labelsOf = (axis: Scale.Axis) => {
      const format = formatFor(axis.ticks)

      return new Map(
        Array.map(axis.ticks, (tick) => [
          Scale.stepOf({ range: axis.range, value: tick, steps: topLevel }),
          format(tick),
        ]),
      )
    }

    const plotColumnsBeside = (labels: ReadonlyMap<number, string>) =>
      Number.max(size.columns - labelWidth(labels) - 1, 1)

    const axisOf = (someLines: ReadonlyArray<Line>) =>
      Function.pipe(
        someLines,
        Array.flatMap((line) => line.values),
        Scale.rangeFromZero,
        Scale.roundAxis(topLevel),
      )

    const plotColumnsFor = Function.flow(axisOf, labelsOf, plotColumnsBeside)

    const newest = (columns: number) =>
      Array.map(lines, (line) => ({ ...line, values: Array.takeRight(line.values, columns + 1) }))

    const fitted = newest(plotColumnsFor(lines))
    const shown = newest(plotColumnsFor(fitted))
    const axis = axisOf(shown)
    const labels = labelsOf(axis)
    const width = labelWidth(labels)
    const plotColumns = plotColumnsBeside(labels)

    const drawn = new Map(
      Array.flatMap(shown, (line) => {
        const levels = Array.map(line.values, (value) => Scale.stepOf({ range: axis.range, value, steps: topLevel }))
        const strokes = strokesOf(levels, plotColumns)

        return Array.map(
          strokes,
          (stroke) => [strokeKey(stroke.column, stroke.level), Run.run(stroke.glyph, line.ink)] as const,
        )
      }),
    )

    const cellAt = (column: number, level: number) =>
      Option.fromUndefinedOr(drawn.get(strokeKey(column, level))).pipe(Option.getOrElse(() => Run.run(" ", "muted")))

    const rows = Array.map(Array.range(0, topLevel), (row): Run.Row => {
      const level = topLevel - row
      const maybeAxisLabel = Option.fromUndefinedOr(labels.get(level))

      return [
        Run.run(
          maybeAxisLabel.pipe(
            Option.getOrElse(() => ""),
            String.padStart(width),
          ),
          "muted",
        ),
        Run.run(Option.isSome(maybeAxisLabel) ? "┤" : "│", "muted"),
        ...Run.runsOf(Array.makeBy(plotColumns, (column) => cellAt(column, level))),
      ]
    })

    return {
      rows,
      labelColumns: width,
      plotColumns,
      drawnPerLine: Array.map(shown, (line) => Number.min(line.values.length, plotColumns + 1)),
    }
  },
)
