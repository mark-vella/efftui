import * as Array from "effect/Array"
import * as BigInt from "effect/BigInt"
import * as DateTime from "effect/DateTime"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as String from "effect/String"

import * as DurationBuckets from "@efftui/tracer/DurationBuckets.ts"
import { ruler } from "@efftui/tracer/Ruler.ts"
import * as ViewWindow from "@efftui/tracer/ViewWindow.ts"
import { cells } from "@efftui/tracer/bars.ts"
import { shortDuration, shortLowerBound, shortUpperBound } from "@efftui/tracer/span-text.ts"
import { cellWidth, displayText, plural } from "@efftui/ui/display-text.ts"
import type { DisplayText } from "@efftui/ui/display-text.ts"

import * as LatencyGrid from "./LatencyGrid.ts"
import type { Band, CellSummary, Grid, GridSize, NameFilter, TimeAxis } from "./LatencyGrid.ts"

export type Ink = "label" | "accent" | "axis" | "density" | "row"

export type Segment = {
  readonly text: DisplayText
  readonly fg: Ink
  readonly bg: Ink
}

const labelWidth = 6

const axisWidth = 1

export const gridSize = (area: GridSize): GridSize => ({
  columns: area.columns - labelWidth - axisWidth,
  rows: area.rows - 1,
})

const ramp: Array.NonEmptyReadonlyArray<string> = ["░", "▒", "▓", "█"]

export const densityGlyph: {
  (mostSpans: number): (count: number) => string
  (count: number, mostSpans: number): string
} = Function.dual(2, (count: number, mostSpans: number): string =>
  count === 0
    ? " "
    : Array.getUnsafe(
        ramp,
        Number.clamp(Math.ceil((ramp.length * Math.log1p(count)) / Math.log1p(mostSpans)) - 1, {
          minimum: 0,
          maximum: ramp.length - 1,
        }),
      ),
)

const boundText = (bucket: DurationBuckets.Bucket) =>
  bucket === DurationBuckets.lastBucket ? "∞" : shortUpperBound(DurationBuckets.upperBound(bucket))

export const bandLabel = (band: Band) => boundText(band.last)

export const bandRange = (band: Band) => {
  const lower = `> ${shortLowerBound(DurationBuckets.upperBound(band.first - 1))}`

  if (band.last === DurationBuckets.lastBucket) {
    return band.first === 0 ? "any duration" : lower
  }

  return band.first === 0 ? `≤ ${bandLabel(band)}` : `${lower} and ≤ ${bandLabel(band)}`
}

const segment = (text: string, fg: Ink, bg: Ink = "row"): Segment => ({ text: displayText(text), fg, bg })

const withText = (segments: ReadonlyArray<Segment>) => Array.filter(segments, (drawn) => drawn.text.length > 0)

const bandRow = (grid: Grid, band: number, cursor: LatencyGrid.Cell, labelled: boolean): ReadonlyArray<Segment> => {
  const glyphs = Array.makeBy(grid.time.columns, (column) =>
    densityGlyph(LatencyGrid.countAt(grid, { column, band }), grid.mostSpans),
  )

  const label = segment(
    String.padStart(labelWidth)(labelled ? bandLabel(Array.getUnsafe(grid.bands, band)) : ""),
    band === cursor.band ? "accent" : "label",
  )

  const axis = segment(labelled ? "┤" : "│", "axis")

  if (band !== cursor.band) {
    return [label, axis, segment(Array.join(glyphs, ""), "density")]
  }

  return withText([
    label,
    axis,
    segment(Array.join(Array.take(glyphs, cursor.column), ""), "density"),
    segment(" ", "row", "accent"),
    segment(Array.join(Array.drop(glyphs, cursor.column + 1), ""), "density"),
  ])
}

const timeRuler = (time: TimeAxis) =>
  Option.match(ViewWindow.make({ start: time.end - BigInt.BigInt(time.columns) * time.step, end: time.end }), {
    onNone: () => "",
    onSome: (window) => ruler(window, cells(time.columns), time.newest),
  })

const blankRow = () => [segment(" ".repeat(labelWidth), "row"), segment("│", "axis")]

const bandRows = (grid: Grid, cursor: LatencyGrid.Cell, rows: number) => {
  const height = Math.floor(rows / grid.bands.length)
  const blank = rows - height * grid.bands.length

  return [
    ...(blank > 0 ? Array.makeBy(blank, blankRow) : []),
    ...Array.flatMap(Array.reverse(Array.range(0, grid.bands.length - 1)), (band) =>
      Array.makeBy(height, (row) => bandRow(grid, band, cursor, row === 0)),
    ),
  ]
}

/** `rows` rows of bands, each band the same number of rows high, the cursor cell drawn solid in the accent. */
export const chartRows: {
  (cursor: LatencyGrid.Cell, rows: number): (grid: Grid) => ReadonlyArray<ReadonlyArray<Segment>>
  (grid: Grid, cursor: LatencyGrid.Cell, rows: number): ReadonlyArray<ReadonlyArray<Segment>>
} = Function.dual(3, (grid: Grid, cursor: LatencyGrid.Cell, rows: number): ReadonlyArray<ReadonlyArray<Segment>> => [
  ...bandRows(grid, LatencyGrid.clampedCell(grid, cursor), rows),
  [segment(" ".repeat(labelWidth), "row"), segment("└", "axis"), segment(timeRuler(grid.time), "label")],
])

const agoText = (nanos: bigint) => shortDuration(Number.Number(nanos))

const topNames = 3

const nameCounts = (summary: CellSummary) =>
  Array.map(Array.take(summary.names, topNames), ({ name, count }) => `${name} ${count}`)

const moreNames = (summary: CellSummary, shown: number) =>
  summary.names.length > shown ? [`+${summary.names.length - shown} more`] : []

const namesLine = (summary: CellSummary, shown: number, separator: string) =>
  Array.join([...Array.take(nameCounts(summary), shown), ...moreNames(summary, shown)], separator)

const namesFitting = (summary: CellSummary, width: number) =>
  Option.getOrElse(
    Array.findFirst(Array.reverse(Array.range(0, nameCounts(summary).length)), (shown) =>
      Option.liftPredicate(namesLine(summary, shown, "  "), (line) => cellWidth(line) <= width),
    ),
    () => "",
  )

export const relativeEnded = ({ nanosBeforeNewest: { from, to } }: CellSummary) =>
  from === 0n ? "ended with the newest span" : `ended ${agoText(from)} to ${agoText(to)} before the newest span`

const isoTime = (nanos: bigint) => Option.map(DateTime.make(Number.Number(nanos / 1_000_000n)), DateTime.formatIso)

const absoluteEnded = (summary: CellSummary) =>
  Option.match(Option.all([isoTime(summary.endedBetween.from), isoTime(summary.endedBetween.to)]), {
    onNone: () => relativeEnded(summary),
    onSome: ([from, to]) => `ended ${from} to ${to}`,
  })

const cellText = (summary: CellSummary, ended: string, separator: string) =>
  Array.join([bandRange(summary.band), ended, plural(summary.count, "span")], separator)

/** The cell's durations, time range and count, then as many of its three most frequent names as fit `width`. */
export const footerLines: {
  (width: number): (summary: CellSummary) => readonly [string, string]
  (summary: CellSummary, width: number): readonly [string, string]
} = Function.dual(2, (summary: CellSummary, width: number): readonly [string, string] => [
  cellText(summary, relativeEnded(summary), "  "),
  namesFitting(summary, width),
])

export const copiedText = (summary: CellSummary) => {
  const cell = cellText(summary, absoluteEnded(summary), ", ")

  return summary.count === 0 ? cell : `${cell}: ${namesLine(summary, topNames, ", ")}`
}

export const scopeText: {
  (grid: Option.Option<Grid>): (filter: NameFilter) => string
  (filter: NameFilter, grid: Option.Option<Grid>): string
} = Function.dual(2, (filter: NameFilter, grid: Option.Option<Grid>): string => {
  const counts = Option.match(grid, {
    onNone: () => [],
    onSome: ({ counted, total }) => [
      counted === total ? plural(total, "ended span") : `${counted} of ${plural(total, "ended span")}`,
    ],
  })

  return Array.join(
    [
      LatencyGrid.NameFilter.match(filter, {
        AllNames: () => "all spans",
        OneName: ({ name }) => `only ${name}`,
      }),
      ...counts,
    ],
    " · ",
  )
})

export type ShownNames = {
  readonly names: ReadonlyArray<LatencyGrid.NameCount>
  readonly more: number
}

export const cellNames: {
  (shown: number): (summary: CellSummary) => ShownNames
  (summary: CellSummary, shown: number): ShownNames
} = Function.dual(2, (summary: CellSummary, shown: number): ShownNames => ({
  names: Array.take(summary.names, shown),
  more: Number.max(summary.names.length - shown, 0),
}))

export const compactNames = (summary: CellSummary) => namesLine(summary, topNames, "  ")
