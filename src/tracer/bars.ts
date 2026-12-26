import * as Brand from "effect/Brand"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Schema from "effect/Schema"

/** A whole number of terminal cells from 0 to `maxCells`. */
export type Cells = Brand.Branded<number, "Cells">

export const maxCells = 10_000

const Cells = Brand.check<Cells>(Schema.isInt(), Schema.isBetween({ minimum: 0, maximum: maxCells }))

/** A position on the timeline in whole cells plus eighths of a cell (0..7). */
export type CellOffset = {
  readonly cell: number
  readonly eighths: number
}

/** `end` is exclusive and always after `start`. */
export type Bar = {
  readonly start: CellOffset
  readonly end: CellOffset
}

/** `bar` is the span's tone colour; `row` is the row's own background, including a selection highlight. */
export type Ink = "bar" | "row"

/** One styled span of a painted row: `text` drawn in `fg` on `bg`; a whole bar cell is `█`, a whole row cell a space. */
export type BarRun = {
  readonly text: string
  readonly fg: Ink
  readonly bg: Ink
}

export const eighthsPerCell = 8

/** Rounds a layout measurement down to whole cells, at most `maxCells`; a negative or non-finite one is 0. */
export const cells = (count: number): Cells =>
  Cells(Number.Number.isFinite(count) ? Number.clamp(Math.floor(count), { minimum: 0, maximum: maxCells }) : 0)

const leftEighthBlocks = "▏▎▍▌▋▊▉"

const leftBlock = (eighths: number): string => leftEighthBlocks.charAt(eighths - 1)

const solid: Record<Ink, string> = { bar: "█", row: " " }

const solidRun = (count: number, ink: Ink): ReadonlyArray<BarRun> =>
  count > 0 ? [{ text: solid[ink].repeat(count), fg: ink, bg: ink }] : []

const leadingEdge = (eighths: number): BarRun => ({ text: leftBlock(eighths), fg: "row", bg: "bar" })

const trailingEdge = (eighths: number): BarRun => ({ text: leftBlock(eighths), fg: "bar", bg: "row" })

/**
 * Styled runs covering one row `width` cells wide. A bar inside a single cell
 * grows to the nearer edge of that cell, because no glyph fills only its middle.
 */
export const paint: {
  (width: Cells): (bar: Bar) => ReadonlyArray<BarRun>
  (bar: Bar, width: Cells): ReadonlyArray<BarRun>
} = Function.dual(2, (bar: Bar, width: Cells): ReadonlyArray<BarRun> => {
  const { start, end } = bar

  if (start.cell === end.cell) {
    const edge = start.eighths + end.eighths <= eighthsPerCell ? trailingEdge(end.eighths) : leadingEdge(start.eighths)

    return [...solidRun(start.cell, "row"), edge, ...solidRun(width - start.cell - 1, "row")]
  }

  const leading = start.eighths > 0 ? [leadingEdge(start.eighths)] : []
  const trailing = end.eighths > 0 ? [trailingEdge(end.eighths)] : []
  const fillStart = start.cell + leading.length

  return [
    ...solidRun(start.cell, "row"),
    ...leading,
    ...solidRun(end.cell - fillStart, "bar"),
    ...trailing,
    ...solidRun(width - end.cell - trailing.length, "row"),
  ]
})
