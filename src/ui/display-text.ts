import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as String from "effect/String"

const maxLength = 512

const unprintable = /[\p{Cc}\p{Zl}\p{Zp}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu

export type DisplayText = typeof DisplayText.Type

/**
 * Text that is safe to write to the terminal: one line, no control characters or bidirectional formatting characters,
 * at most 512 characters.
 */
export const DisplayText = Schema.String.check(
  Schema.isMaxLength(maxLength),
  Schema.isPattern(/^[^\p{Cc}\p{Zl}\p{Zp}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]*$/u),
).pipe(Schema.brand("DisplayText"))

const printable = String.replaceAll(unprintable, " ")

/**
 * `text` cut to 512 characters, with every control character, line or paragraph separator and bidirectional formatting
 * character turned into a space.
 */
export const displayText = (text: string): DisplayText => DisplayText.make(printable(String.takeLeft(text, maxLength)))

/** `count` and `noun`, with an `s` on the noun unless `count` is 1. */
export const plural: {
  (noun: string): (count: number) => string
  (count: number, noun: string): string
} = Function.dual(2, (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`)

const ellipsis = "…"

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" })

export const cellWidth = (text: string) => Bun.stringWidth(text)

const charactersOf = (text: string) =>
  Function.pipe(
    graphemes.segment(text),
    Array.fromIterable,
    Array.map((grapheme) => grapheme.segment),
  )

const joined = (characters: ReadonlyArray<string>) => Array.join(characters, "")

const countWithin = (characters: ReadonlyArray<string>, limit: number, sizeOf: (character: string) => number) =>
  Function.pipe(
    characters,
    Array.scan(0, (sum, character) => sum + sizeOf(character)),
    Array.drop(1),
    Array.countBy((used) => used <= limit),
  )

const fittingCount = (characters: ReadonlyArray<string>, cells: number) => countWithin(characters, cells, cellWidth)

const fittingStart = (characters: ReadonlyArray<string>, cells: number) =>
  joined(Array.take(characters, fittingCount(characters, cells)))

const fittingEnd = (characters: ReadonlyArray<string>, cells: number) =>
  joined(Array.takeRight(characters, fittingCount(Array.reverse(characters), cells)))

export const takeCells: {
  (cells: number): (text: string) => string
  (text: string, cells: number): string
} = Function.dual(2, (text: string, cells: number): string => fittingStart(charactersOf(text), cells))

const labelLength = 128

/**
 * `label` as `displayText` shows it, but at most 128 characters: a longer label keeps the whole characters that fit
 * before an ellipsis.
 */
export const labelText = (label: string): DisplayText => {
  const shown = printable(String.takeLeft(label, labelLength + 1))

  if (label.length <= labelLength) {
    return DisplayText.make(shown)
  }

  const characters = Array.dropRight(charactersOf(shown), 1)
  const kept = countWithin(characters, labelLength - 1, String.length)

  return DisplayText.make(`${joined(Array.take(characters, kept))}${ellipsis}`)
}

const cut = (text: string, cells: number, kept: (characters: ReadonlyArray<string>, room: number) => string) => {
  if (cellWidth(text) <= cells) {
    return text
  }

  return cells < 1 ? "" : kept(charactersOf(text), cells - 1)
}

export const endEllipsis: {
  (cells: number): (text: string) => string
  (text: string, cells: number): string
} = Function.dual(2, (text: string, cells: number): string =>
  cut(text, cells, (characters, room) => `${fittingStart(characters, room)}${ellipsis}`),
)

export const startEllipsis: {
  (cells: number): (text: string) => string
  (text: string, cells: number): string
} = Function.dual(2, (text: string, cells: number): string =>
  cut(text, cells, (characters, room) => `${ellipsis}${fittingEnd(characters, room)}`),
)

export const midEllipsis: {
  (cells: number): (text: string) => string
  (text: string, cells: number): string
} = Function.dual(2, (text: string, cells: number): string =>
  cut(text, cells, (characters, room) => {
    const front = fittingStart(characters, Number.round(room / 2, 0))

    return `${front}${ellipsis}${fittingEnd(characters, room - cellWidth(front))}`
  }),
)

const blank = /^\s+$/u

const dots = /^·+$/u

const fits = (text: string, cells: number) => text.length <= maxLength && cellWidth(text) <= cells

const segmentFollows = Function.flow(String.trimStart, String.startsWith("·"))

type Cut = { readonly kept: string; readonly beforeSegment: boolean }

const wholeCharactersWithinReach = (text: string) => {
  const reach = String.takeLeft(text, maxLength + 1)
  const characters = charactersOf(reach)

  return reach.length === text.length ? characters : Array.dropRight(characters, 1)
}

const cutsOf = (text: string): ReadonlyArray<Cut> => {
  const characters = wholeCharactersWithinReach(text)

  if (!Array.isReadonlyArrayNonEmpty(characters)) {
    return []
  }

  const runs = Function.pipe(
    characters,
    Array.groupWith((one, other) => blank.test(one) === blank.test(other)),
    Array.map(joined),
  )

  const prefixes = Function.pipe(
    runs,
    Array.scan("", (prefix, run) => `${prefix}${run}`),
    Array.drop(1),
  )

  const segmentBeyond = Function.pipe(text, String.slice(joined(characters).length), segmentFollows)

  return Array.filterMap(Array.zip(runs, prefixes), ([run, kept], index) =>
    blank.test(run) || dots.test(run) || index + 1 >= runs.length
      ? Result.failVoid
      : Result.succeed({
          kept,
          beforeSegment: Option.match(Array.get(runs, index + 2), {
            onNone: () => segmentBeyond,
            onSome: String.startsWith("·"),
          }),
        }),
  )
}

const longestFitting = (cuts: ReadonlyArray<Cut>, cells: number) =>
  Array.findLast(cuts, (candidate) => fits(`${candidate.kept} ${ellipsis}`, cells))

export const tokenEllipsis: {
  (cells: number): (text: string) => DisplayText
  (text: string, cells: number): DisplayText
} = Function.dual(2, (text: string, cells: number): DisplayText => {
  const shown = printable(text)

  if (fits(shown, cells)) {
    return DisplayText.make(shown)
  }

  if (cells < 1) {
    return displayText("")
  }

  const cuts = cutsOf(shown)

  const cutsBeforeSegment = Array.filter(cuts, (candidate) => candidate.beforeSegment)

  return longestFitting(cutsBeforeSegment, cells).pipe(
    Option.orElse(() => longestFitting(cuts, cells)),
    Option.match({ onNone: () => ellipsis, onSome: (fitted) => `${fitted.kept} ${ellipsis}` }),
    displayText,
  )
})

export const padEndToCells: {
  (cells: number): (text: string) => string
  (text: string, cells: number): string
} = Function.dual(
  2,
  (text: string, cells: number): string => `${text}${" ".repeat(Number.max(cells - cellWidth(text), 0))}`,
)

export const padStartToCells: {
  (cells: number): (text: string) => string
  (text: string, cells: number): string
} = Function.dual(
  2,
  (text: string, cells: number): string => `${" ".repeat(Number.max(cells - cellWidth(text), 0))}${text}`,
)

const lineBreak = /\r\n|[\n\r\u2028\u2029]/

export const firstLine = (text: string) => Function.pipe(text, String.split(lineBreak), Array.headNonEmpty)

const packed = (pieces: ReadonlyArray<string>, cells: number, joiner: string): ReadonlyArray<string> =>
  Array.reduce(pieces, Array.empty<string>(), (rows, piece) =>
    Array.match(rows, {
      onEmpty: () => [piece],
      onNonEmpty: (some) => {
        const extended = `${Array.lastNonEmpty(some)}${joiner}${piece}`

        return cellWidth(extended) <= cells ? [...Array.initNonEmpty(some), extended] : [...some, piece]
      },
    }),
  )

type Row = { readonly characters: ReadonlyArray<string>; readonly cells: number }

const cellRows = (line: string, cells: number): ReadonlyArray<string> =>
  Function.pipe(
    printable(line),
    charactersOf,
    Array.reduce(Array.of<Row>({ characters: [], cells: 0 }), (rows, character) => {
      const last = Array.lastNonEmpty(rows)
      const width = cellWidth(character)

      return last.cells + width <= cells || last.characters.length === 0
        ? Array.append(Array.initNonEmpty(rows), {
            characters: [...last.characters, character],
            cells: last.cells + width,
          })
        : Array.append(rows, { characters: [character], cells: width })
    }),
    Array.map((row) => joined(row.characters)),
  )

export const wrapCells: {
  (cells: number): (text: string) => ReadonlyArray<DisplayText>
  (text: string, cells: number): ReadonlyArray<DisplayText>
} = Function.dual(2, (text: string, cells: number): ReadonlyArray<DisplayText> =>
  Function.pipe(
    text,
    String.split(lineBreak),
    Array.flatMap((line) => cellRows(line, Number.max(cells, 1))),
    Array.map(displayText),
  ),
)

export const wrapPhrases: {
  (cells: number): (phrases: ReadonlyArray<string>) => ReadonlyArray<DisplayText>
  (phrases: ReadonlyArray<string>, cells: number): ReadonlyArray<DisplayText>
} = Function.dual(2, (phrases: ReadonlyArray<string>, cells: number): ReadonlyArray<DisplayText> => {
  const width = Number.max(cells, 1)

  const pieces = Array.flatMap(phrases, (phrase): ReadonlyArray<string> => {
    const shown = printable(phrase)

    return cellWidth(shown) <= width
      ? [shown]
      : Array.flatMap(String.split(shown, " "), (word) => (cellWidth(word) <= width ? [word] : cellRows(word, width)))
  })

  return Array.map(packed(pieces, width, " "), displayText)
})

export const wrapWords: {
  (cells: number): (text: string) => ReadonlyArray<DisplayText>
  (text: string, cells: number): ReadonlyArray<DisplayText>
} = Function.dual(2, (text: string, cells: number): ReadonlyArray<DisplayText> => wrapPhrases([text], cells))
