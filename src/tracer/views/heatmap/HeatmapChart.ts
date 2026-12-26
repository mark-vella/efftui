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
import * as SpanText from "@efftui/tracer/span-text.ts"
import * as DisplayText from "@efftui/ui/display-text.ts"

import * as LatencyGrid from "./LatencyGrid.ts"

export type Ink = "label" | "accent" | "axis" | "density" | "row"

export type Segment = {
  readonly text: DisplayText.DisplayText
  readonly fg: Ink
  readonly bg: Ink
}

const labelWidth = 6

const axisWidth = 1

export const gridSize = (area: LatencyGrid.GridSize): LatencyGrid.GridSize => ({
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
  bucket === DurationBuckets.lastBucket ? "∞" : SpanText.shortUpperBound(DurationBuckets.upperBound(bucket))

export const bandLabel = (band: LatencyGrid.Band) => boundText(band.last)

export const bandRange = (band: LatencyGrid.Band) => {
  const lower = `> ${SpanText.shortLowerBound(DurationBuckets.upperBound(band.first - 1))}`

  if (band.last === DurationBuckets.lastBucket) {
    return band.first === 0 ? "any duration" : lower
  }

  return band.first === 0 ? `≤ ${bandLabel(band)}` : `${lower} and ≤ ${bandLabel(band)}`
}

const segment = (text: string, fg: Ink, bg: Ink = "row"): Segment => ({ text: DisplayText.displayText(text), fg, bg })

const withText = (segments: ReadonlyArray<Segment>) => Array.filter(segments, (drawn) => drawn.text.length > 0)

const bandRow = (
  grid: LatencyGrid.Grid,
  row: { readonly band: number; readonly cursor: LatencyGrid.Cell; readonly labelled: boolean },
): ReadonlyArray<Segment> => {
  const glyphs = Array.makeBy(grid.time.columns, (column) =>
    densityGlyph(LatencyGrid.countAt(grid, { column, band: row.band }), grid.mostSpans),
  )

  const label = segment(
    Function.pipe(row.labelled ? bandLabel(Array.getUnsafe(grid.bands, row.band)) : "", String.padStart(labelWidth)),
    row.band === row.cursor.band ? "accent" : "label",
  )

  const axis = segment(row.labelled ? "┤" : "│", "axis")

  if (row.band !== row.cursor.band) {
    return [label, axis, segment(Array.join(glyphs, ""), "density")]
  }

  return withText([
    label,
    axis,
    segment(Function.pipe(glyphs, Array.take(row.cursor.column), Array.join("")), "density"),
    segment(" ", "row", "accent"),
    segment(Function.pipe(glyphs, Array.drop(row.cursor.column + 1), Array.join("")), "density"),
  ])
}

const timeRuler = (time: LatencyGrid.TimeAxis) =>
  Option.match(ViewWindow.make({ start: time.end - BigInt.BigInt(time.columns) * time.step, end: time.end }), {
    onNone: () => "",
    onSome: (window) => ruler(window, cells(time.columns), time.newest),
  })

const blankRow = () => [segment(" ".repeat(labelWidth), "row"), segment("│", "axis")]

const bandRows = (grid: LatencyGrid.Grid, cursor: LatencyGrid.Cell, rows: number) => {
  const height = Math.floor(rows / grid.bands.length)
  const blank = rows - height * grid.bands.length

  return [
    ...(blank > 0 ? Array.makeBy(blank, blankRow) : []),
    ...Function.pipe(
      Array.range(0, grid.bands.length - 1),
      Array.reverse,
      Array.flatMap((band) => Array.makeBy(height, (row) => bandRow(grid, { band, cursor, labelled: row === 0 }))),
    ),
  ]
}

/** `rows` rows of bands, each band the same number of rows high, the cursor cell drawn solid in the accent. */
export const chartRows: {
  (cursor: LatencyGrid.Cell, rows: number): (grid: LatencyGrid.Grid) => ReadonlyArray<ReadonlyArray<Segment>>
  (grid: LatencyGrid.Grid, cursor: LatencyGrid.Cell, rows: number): ReadonlyArray<ReadonlyArray<Segment>>
} = Function.dual(
  3,
  (grid: LatencyGrid.Grid, cursor: LatencyGrid.Cell, rows: number): ReadonlyArray<ReadonlyArray<Segment>> => [
    ...bandRows(grid, LatencyGrid.clampedCell(grid, cursor), rows),
    [segment(" ".repeat(labelWidth), "row"), segment("└", "axis"), segment(timeRuler(grid.time), "label")],
  ],
)

const agoText = (nanos: bigint) => SpanText.shortDuration(Number.Number(nanos))

const topNames = 3

const nameCounts = (summary: LatencyGrid.CellSummary) =>
  Function.pipe(
    summary.names,
    Array.take(topNames),
    Array.map((nameCount) => `${nameCount.name} ${nameCount.count}`),
  )

const moreNames = (summary: LatencyGrid.CellSummary, shown: number) =>
  summary.names.length > shown ? [`+${summary.names.length - shown} more`] : []

const namesLine = (summary: LatencyGrid.CellSummary, shown: number, separator: string) =>
  Array.join([...Array.take(nameCounts(summary), shown), ...moreNames(summary, shown)], separator)

const namesFitting = (summary: LatencyGrid.CellSummary, width: number) =>
  Function.pipe(
    Array.range(0, nameCounts(summary).length),
    Array.reverse,
    Array.findFirst((shown) =>
      Option.liftPredicate(namesLine(summary, shown, "  "), (line) => DisplayText.cellWidth(line) <= width),
    ),
    Option.getOrElse(() => ""),
  )

export const relativeEnded = (summary: LatencyGrid.CellSummary) =>
  summary.nanosBeforeNewest.from === 0n
    ? "ended with the newest span"
    : `ended ${agoText(summary.nanosBeforeNewest.from)} to ${agoText(summary.nanosBeforeNewest.to)} before the newest span`

const isoTime = (nanos: bigint) =>
  Function.pipe(Number.Number(nanos / 1_000_000n), DateTime.make, Option.map(DateTime.formatIso))

const absoluteEnded = (summary: LatencyGrid.CellSummary) =>
  Option.match(Option.all([isoTime(summary.endedBetween.from), isoTime(summary.endedBetween.to)]), {
    onNone: () => relativeEnded(summary),
    onSome: ([from, to]) => `ended ${from} to ${to}`,
  })

const cellText = (summary: LatencyGrid.CellSummary, words: { readonly ended: string; readonly separator: string }) =>
  Array.join([bandRange(summary.band), words.ended, DisplayText.plural(summary.count, "span")], words.separator)

/** The cell's durations, time range and count, then as many of its three most frequent names as fit `width`. */
export const footerLines: {
  (width: number): (summary: LatencyGrid.CellSummary) => readonly [string, string]
  (summary: LatencyGrid.CellSummary, width: number): readonly [string, string]
} = Function.dual(2, (summary: LatencyGrid.CellSummary, width: number): readonly [string, string] => [
  cellText(summary, { ended: relativeEnded(summary), separator: "  " }),
  namesFitting(summary, width),
])

export const copiedText = (summary: LatencyGrid.CellSummary) => {
  const cell = cellText(summary, { ended: absoluteEnded(summary), separator: ", " })

  return summary.count === 0 ? cell : `${cell}: ${namesLine(summary, topNames, ", ")}`
}

export const scopeText: {
  (maybeGrid: Option.Option<LatencyGrid.Grid>): (filter: LatencyGrid.NameFilter) => string
  (filter: LatencyGrid.NameFilter, maybeGrid: Option.Option<LatencyGrid.Grid>): string
} = Function.dual(2, (filter: LatencyGrid.NameFilter, maybeGrid: Option.Option<LatencyGrid.Grid>): string => {
  const counts = Option.match(maybeGrid, {
    onNone: () => [],
    onSome: (drawn) => [
      drawn.counted === drawn.total
        ? DisplayText.plural(drawn.total, "ended span")
        : `${drawn.counted} of ${DisplayText.plural(drawn.total, "ended span")}`,
    ],
  })

  return Array.join(
    [
      LatencyGrid.NameFilter.match(filter, {
        AllNames: () => "all spans",
        OneName: (oneName) => `only ${oneName.name}`,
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
  (shown: number): (summary: LatencyGrid.CellSummary) => ShownNames
  (summary: LatencyGrid.CellSummary, shown: number): ShownNames
} = Function.dual(2, (summary: LatencyGrid.CellSummary, shown: number): ShownNames => ({
  names: Array.take(summary.names, shown),
  more: Number.max(summary.names.length - shown, 0),
}))

export const compactNames = (summary: LatencyGrid.CellSummary) => namesLine(summary, topNames, "  ")
