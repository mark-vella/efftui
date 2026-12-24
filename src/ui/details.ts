import * as Array from "effect/Array"
import * as Data from "effect/Data"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { scrollTopFor } from "@efftui/app/scroll.ts"
import type { Copyable } from "@efftui/commands/selection.ts"
import type { CommandId } from "@efftui/keymap/keybind.ts"

import { cellWidth, displayText, endEllipsis, padEndToCells, tokenEllipsis } from "./display-text.ts"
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

export const title = (text: string, tone: Tone = "text", copy: Option.Option<Copyable> = Option.none()) =>
  DetailLine.Title({ text, tone, copy })

export const heading = (text: string) => DetailLine.Heading({ text })

export const text = (content: string, tone: Tone = "text", copy: Option.Option<Copyable> = Option.none()) =>
  DetailLine.Text({ text: content, tone, copy })

export const fact = (
  label: string,
  value: string,
  copy: Option.Option<Copyable> = Option.none(),
  tone: Tone = "text",
) => DetailLine.Fact({ label, value, tone, copy })

export const blank = DetailLine.Blank()

export const mostFactLabelCells = (columns: number) => Number.max(Math.floor(columns / 3), 8)

const factLabels = (lines: ReadonlyArray<DetailLine>) =>
  Array.flatMap(lines, (line) => (DetailLine.$is("Fact")(line) ? [cellWidth(displayText(line.label))] : []))

export const factLabelCells = (lines: ReadonlyArray<DetailLine>, columns: number) =>
  Number.min(
    Array.reduce(factLabels(lines), 0, (widest, cells) => Number.max(widest, cells)) + 2,
    mostFactLabelCells(columns),
  )

export const fittedFact = (label: string, value: string, labelWidth: number, columns: number) => {
  const ownLabel = Number.min(cellWidth(displayText(label)) + 2, labelWidth)
  const width = cellWidth(displayText(value)) <= columns - labelWidth ? labelWidth : ownLabel

  return {
    label: padEndToCells(endEllipsis(displayText(label), width - 2), width),
    value: tokenEllipsis(value, columns - width),
  }
}

export const group = (name: string, lines: ReadonlyArray<DetailLine>): ReadonlyArray<DetailLine> =>
  Array.isReadonlyArrayNonEmpty(lines) ? [blank, heading(name), ...lines] : []

export const copyOf = DetailLine.$match({
  Title: ({ copy }) => copy,
  Heading: () => Option.none<Copyable>(),
  Text: ({ copy }) => copy,
  Fact: ({ copy }) => copy,
  Hint: () => Option.none<Copyable>(),
  Blank: () => Option.none<Copyable>(),
})

export const cursorStops = (lines: ReadonlyArray<DetailLine>): ReadonlyArray<number> =>
  Array.filterMap(lines, (line, index) => (DetailLine.$is("Blank")(line) ? Result.failVoid : Result.succeed(index)))

export const shownOffset = (offset: number, lineCount: number, rows: number) =>
  Number.clamp(offset, { minimum: 0, maximum: Number.max(lineCount - rows, 0) })

export const LineCursor = Schema.Struct({ line: Schema.Int, top: Schema.Int })

export type LineCursor = typeof LineCursor.Type

export const cursorAtTop: LineCursor = { line: 0, top: 0 }

const stopIndex = (stops: ReadonlyArray<number>, line: number) =>
  Number.clamp(line, { minimum: 0, maximum: Number.max(stops.length - 1, 0) })

export const cursorLine = (cursor: LineCursor, lines: ReadonlyArray<DetailLine>): Option.Option<number> => {
  const stops = cursorStops(lines)

  return Array.get(stops, stopIndex(stops, cursor.line))
}

export const movedCursor = (
  cursor: LineCursor,
  lines: ReadonlyArray<DetailLine>,
  rows: number,
  offset: number,
): LineCursor => {
  const stops = cursorStops(lines)
  const line = stopIndex(stops, cursor.line + offset)
  const at = Option.getOrElse(Array.get(stops, line), () => 0)

  return { line, top: scrollTopFor(cursor.top, at, lines.length, rows) }
}

export const copyAtCursor = (cursor: LineCursor, lines: ReadonlyArray<DetailLine>): Option.Option<Copyable> =>
  Option.flatMap(
    Option.flatMap(cursorLine(cursor, lines), (index) => Array.get(lines, index)),
    copyOf,
  )

export type Ranked = {
  readonly line: DetailLine
  readonly rank: number
}

const fittedLines = (ranked: ReadonlyArray<Ranked>, rows: number): ReadonlyArray<NumberedLine<DetailLine>> => {
  const kept = Array.take(
    Array.sort(
      Array.map(ranked, ({ rank }) => rank),
      Order.Number,
    ),
    rows,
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

export const shownLines = (
  view: DetailsView,
  shown: { readonly full: boolean; readonly top: number; readonly rows: number },
): ReadonlyArray<NumberedLine<DetailLine>> =>
  shown.full
    ? Function.pipe(numberLines(view.full), Array.drop(shown.top), Array.take(shown.rows))
    : fittedLines(view.summary, shown.rows)
