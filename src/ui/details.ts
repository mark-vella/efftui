import * as Array from "effect/Array"
import * as Data from "effect/Data"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Predicate from "effect/Predicate"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { scrollTopFor } from "@efftui/app/scroll.ts"
import type { Copyable } from "@efftui/commands/selection.ts"
import type { CommandId } from "@efftui/keymap/keybind.ts"

import * as DisplayText from "./display-text.ts"
import { numberLines } from "./numbered-lines.ts"
import type { NumberedLine } from "./numbered-lines.ts"

export type Tone = "text" | "muted" | "success" | "warning" | "error" | "info"

export type DetailLine = Data.TaggedEnum<{
  Title: { readonly text: string; readonly tone: Tone; readonly copy: Option.Option<Copyable> }
  Heading: { readonly text: string }
  Text: { readonly text: string; readonly tone: Tone; readonly copy: Option.Option<Copyable> }
  Fact: { readonly label: string; readonly value: string; readonly tone: Tone; readonly copy: Option.Option<Copyable> }
  Hint: { readonly text: string; readonly command: CommandId; readonly action: string }
  Blank: {}
}>

export const DetailLine = Data.taggedEnum<DetailLine>()

type LineOptions = [tone?: Tone, copy?: Option.Option<Copyable>]

export const title = (text: string, ...[tone = "text", copy = Option.none()]: LineOptions) =>
  DetailLine.Title({ text, tone, copy })

export const heading = (text: string) => DetailLine.Heading({ text })

export const text = (content: string, ...[tone = "text", copy = Option.none()]: LineOptions) =>
  DetailLine.Text({ text: content, tone, copy })

export const fact: {
  (value: string, maybeCopy?: Option.Option<Copyable>, tone?: Tone): (label: string) => DetailLine
  (label: string, value: string, maybeCopy?: Option.Option<Copyable>, tone?: Tone): DetailLine
} = Function.dual(
  (args) => Predicate.isString(args[1]),
  (label: string, value: string, maybeCopy: Option.Option<Copyable> = Option.none(), tone: Tone = "text"): DetailLine =>
    DetailLine.Fact({ label, value, tone, copy: maybeCopy }),
)

export const blank = DetailLine.Blank()

export const mostFactLabelCells = (columns: number) => Number.max(Math.floor(columns / 3), 8)

const factLabelWidths = (lines: ReadonlyArray<DetailLine>) =>
  Function.pipe(
    lines,
    Array.filter(DetailLine.$is("Fact")),
    Array.map((line) => DisplayText.cellWidth(DisplayText.displayText(line.label))),
  )

export const factLabelCells: {
  (columns: number): (lines: ReadonlyArray<DetailLine>) => number
  (lines: ReadonlyArray<DetailLine>, columns: number): number
} = Function.dual(2, (lines: ReadonlyArray<DetailLine>, columns: number): number =>
  Number.min(
    Array.reduce(factLabelWidths(lines), 0, (widest, cells) => Number.max(widest, cells)) + 2,
    mostFactLabelCells(columns),
  ),
)

type FittedFact = { readonly label: string; readonly value: DisplayText.DisplayText }

type FactText = { readonly label: string; readonly value: string }

type FactSpace = { readonly labelWidth: number; readonly columns: number }

export const fittedFact: {
  (space: FactSpace): (labelled: FactText) => FittedFact
  (labelled: FactText, space: FactSpace): FittedFact
} = Function.dual(2, (labelled: FactText, space: FactSpace): FittedFact => {
  const { label, value } = labelled
  const { labelWidth, columns } = space
  const ownLabel = Number.min(DisplayText.cellWidth(DisplayText.displayText(label)) + 2, labelWidth)
  const width = DisplayText.cellWidth(DisplayText.displayText(value)) <= columns - labelWidth ? labelWidth : ownLabel

  return {
    label: DisplayText.padEndToCells(DisplayText.endEllipsis(DisplayText.displayText(label), width - 2), width),
    value: DisplayText.tokenEllipsis(value, columns - width),
  }
})

export const group: {
  (lines: ReadonlyArray<DetailLine>): (name: string) => ReadonlyArray<DetailLine>
  (name: string, lines: ReadonlyArray<DetailLine>): ReadonlyArray<DetailLine>
} = Function.dual(2, (name: string, lines: ReadonlyArray<DetailLine>): ReadonlyArray<DetailLine> =>
  Array.isReadonlyArrayNonEmpty(lines) ? [blank, heading(name), ...lines] : [],
)

export const copyOf = DetailLine.$match({
  Title: (line) => line.copy,
  Heading: () => Option.none<Copyable>(),
  Text: (line) => line.copy,
  Fact: (line) => line.copy,
  Hint: () => Option.none<Copyable>(),
  Blank: () => Option.none<Copyable>(),
})

export const cursorStops = (lines: ReadonlyArray<DetailLine>): ReadonlyArray<number> =>
  Array.filterMap(lines, (line, index) => (DetailLine.$is("Blank")(line) ? Result.failVoid : Result.succeed(index)))

export const shownOffset: {
  (lineCount: number, rows: number): (offset: number) => number
  (offset: number, lineCount: number, rows: number): number
} = Function.dual(3, (offset: number, lineCount: number, rows: number): number =>
  Number.clamp(offset, { minimum: 0, maximum: Number.max(lineCount - rows, 0) }),
)

export type LineCursor = typeof LineCursor.Type

export const LineCursor = Schema.Struct({ line: Schema.Int, top: Schema.Int })

export const cursorAtTop: LineCursor = { line: 0, top: 0 }

const stopIndex = (stops: ReadonlyArray<number>, line: number) =>
  Number.clamp(line, { minimum: 0, maximum: Number.max(stops.length - 1, 0) })

export const cursorLine: {
  (lines: ReadonlyArray<DetailLine>): (cursor: LineCursor) => Option.Option<number>
  (cursor: LineCursor, lines: ReadonlyArray<DetailLine>): Option.Option<number>
} = Function.dual(2, (cursor: LineCursor, lines: ReadonlyArray<DetailLine>): Option.Option<number> => {
  const stops = cursorStops(lines)

  return Array.get(stops, stopIndex(stops, cursor.line))
})

type CursorMove = {
  readonly lines: ReadonlyArray<DetailLine>
  readonly rows: number
  readonly offset: number
}

export const movedCursor: {
  (move: CursorMove): (cursor: LineCursor) => LineCursor
  (cursor: LineCursor, move: CursorMove): LineCursor
} = Function.dual(2, (cursor: LineCursor, move: CursorMove): LineCursor => {
  const { lines, rows, offset } = move
  const stops = cursorStops(lines)
  const line = stopIndex(stops, cursor.line + offset)
  const at = Array.get(stops, line).pipe(Option.getOrElse(() => 0))

  return { line, top: scrollTopFor(cursor.top, { selectedIndex: at, rowCount: lines.length, viewportRows: rows }) }
})

export const copyAtCursor: {
  (lines: ReadonlyArray<DetailLine>): (cursor: LineCursor) => Option.Option<Copyable>
  (cursor: LineCursor, lines: ReadonlyArray<DetailLine>): Option.Option<Copyable>
} = Function.dual(2, (cursor: LineCursor, lines: ReadonlyArray<DetailLine>): Option.Option<Copyable> =>
  cursorLine(cursor, lines).pipe(
    Option.flatMap((index) => Array.get(lines, index)),
    Option.flatMap(copyOf),
  ),
)

export type Ranked = {
  readonly line: DetailLine
  readonly rank: number
}

const fittedLines = (ranked: ReadonlyArray<Ranked>, rows: number): ReadonlyArray<NumberedLine<DetailLine>> => {
  const kept = Function.pipe(
    ranked,
    Array.map((line) => line.rank),
    (ranks) => Array.sort(ranks, Order.Number),
    Array.take(rows),
  )

  return Array.filterMap(numberLines(ranked), (numbered) =>
    Array.contains(kept, numbered.value.rank)
      ? Result.succeed({ line: numbered.line, value: numbered.value.line })
      : Result.failVoid,
  )
}

export type DetailsView = {
  readonly title: string
  readonly full: ReadonlyArray<DetailLine>
  readonly summary: ReadonlyArray<Ranked>
}

type ShownRows = { readonly full: boolean; readonly top: number; readonly rows: number }

export const shownLines: {
  (shown: ShownRows): (view: DetailsView) => ReadonlyArray<NumberedLine<DetailLine>>
  (view: DetailsView, shown: ShownRows): ReadonlyArray<NumberedLine<DetailLine>>
} = Function.dual(2, (view: DetailsView, shown: ShownRows): ReadonlyArray<NumberedLine<DetailLine>> =>
  shown.full
    ? Function.pipe(numberLines(view.full), Array.drop(shown.top), Array.take(shown.rows))
    : fittedLines(view.summary, shown.rows),
)
