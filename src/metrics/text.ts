import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Order from "effect/Order"

import { cellWidth } from "@efftui/ui/display-text.ts"

import { formatCompactNumber, formatNumber } from "./metric-view.ts"
import type { Format, MetricRow } from "./metric-view.ts"

export const clockTime = DateTime.formatLocal({
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
})

const tenths = (seconds: number) => `${Math.round(seconds * 10) / 10}`

export const spanText = (span: Duration.Duration) => {
  const seconds = Duration.toSeconds(span)

  if (seconds < 10) {
    return `${tenths(seconds)}s`
  }

  if (seconds < 60) {
    return `${Math.round(seconds)}s`
  }

  const minutes = Math.floor(seconds / 60)

  if (minutes < 60) {
    return `${minutes}m ${Math.round(seconds - minutes * 60)}s`
  }

  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

const separator = " · "

type Piece = {
  readonly text: string
  readonly joiner: string
}

const piecesOf = (segments: ReadonlyArray<string>, columns: number): ReadonlyArray<Piece> =>
  Array.flatMap(segments, (segment) =>
    cellWidth(segment) <= columns
      ? [{ text: segment, joiner: separator }]
      : Array.map(segment.split(" "), (word, index) => ({ text: word, joiner: index === 0 ? separator : " " })),
  )

export const wrapSegments = (segments: ReadonlyArray<string>, columns: number): ReadonlyArray<string> =>
  Array.reduce(piecesOf(segments, Number.max(columns, 0)), Array.empty<string>(), (lines, piece) =>
    Array.match(lines, {
      onEmpty: () => [piece.text],
      onNonEmpty: (some) => {
        const last = Array.lastNonEmpty(some)
        const joined = `${last}${piece.joiner}${piece.text}`

        return cellWidth(joined) <= Number.max(columns, 0)
          ? [...Array.initNonEmpty(some), joined]
          : [...some, piece.text]
      },
    }),
  )

export const fittingByPriority = <S extends { readonly text: string; readonly priority: number }>(
  segments: ReadonlyArray<S>,
  columns: number,
): ReadonlyArray<S> => {
  const kept = Array.reduce(
    Array.sort(
      segments,
      Order.mapInput(Number.Order, (segment: S) => segment.priority),
    ),
    { kept: Array.empty<S>(), used: -cellWidth(separator) },
    (fitting, segment) => {
      const next = fitting.used + cellWidth(separator) + cellWidth(segment.text)

      return next <= columns ? { kept: [...fitting.kept, segment], used: next } : fitting
    },
  ).kept

  return Array.filter(segments, (segment) => Array.contains(kept, segment))
}

const widestWord = (text: string) =>
  Array.reduce(text.split(" "), 0, (widest, word) => Number.max(widest, cellWidth(word)))

const wholeWhen =
  (cellsOf: (text: string) => number) =>
  (columns: number, whole: string, compact: string): string =>
    cellsOf(whole) <= columns ? whole : compact

export const wrappedWholeOr = wholeWhen(widestWord)

export const segmentsFit = (segments: ReadonlyArray<string>, columns: number) =>
  Array.every(segments, (segment) => cellWidth(segment) <= columns)

export const wrappedInForms = (
  columns: number,
  whole: ReadonlyArray<string>,
  compact: ReadonlyArray<string>,
): ReadonlyArray<string> => wrapSegments(segmentsFit(whole, columns) ? whole : compact, columns)

export const lineWholeOr = wholeWhen(cellWidth)

export const inBothForms = (text: (format: Format) => string) =>
  [text(formatNumber), text(formatCompactNumber)] as const

const ellipsis = "…"

export const wordsWithin = (text: string, cells: number) => {
  if (cellWidth(text) <= cells) {
    return text
  }

  const words = text.split(" ")
  const counts = words.length < 2 ? [] : Array.reverse(Array.range(1, words.length - 1))

  return Option.getOrElse(
    Array.findFirst(
      Array.map(counts, (count) => `${Array.join(Array.take(words, count), " ")} ${ellipsis}`),
      (shortened) => cellWidth(shortened) <= cells,
    ),
    () => (cells >= 1 ? ellipsis : ""),
  )
}

const needsQuotes = /^$|^#|[\s="\\]|[\p{C}\p{Z}]/u

const escaped = /["\\]|(?! )[\p{C}\p{Z}]/gu

const quotedIfNeeded = (text: string) =>
  needsQuotes.test(text)
    ? `"${text.replaceAll(escaped, (character) =>
        character === '"' || character === "\\"
          ? `\\${character}`
          : `\\u{${(character.codePointAt(0) ?? 0).toString(16)}}`,
      )}"`
    : text

export const tagText = (tag: MetricRow) => `${quotedIfNeeded(tag.label)}=${quotedIfNeeded(tag.value)}`
