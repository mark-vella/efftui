import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Record from "effect/Record"
import * as String from "effect/String"

import { jsonLiteral } from "@efftui/debugger/json-literal.ts"
import { it } from "@efftui/testing/effect-test.ts"

import * as DisplayText from "./display-text.ts"

const emojiAtTheCut = `${"a".repeat(11)}😀${"b".repeat(40)}`

describe("display-text ellipses", () => {
  test("an emoji and a CJK ideograph take two cells", () => {
    expect([
      DisplayText.cellWidth("😀"),
      DisplayText.cellWidth("数据"),
      DisplayText.cellWidth("👩‍👩‍👧"),
      DisplayText.cellWidth("db.query"),
    ]).toEqual([2, 4, 2, 8])
  })

  test("a cut keeps an emoji that fits whole and drops one that would overflow, never halving it", () => {
    expect([
      DisplayText.endEllipsis(emojiAtTheCut, 14),
      DisplayText.endEllipsis(emojiAtTheCut, 13),
      DisplayText.startEllipsis(`${"b".repeat(40)}😀${"a".repeat(11)}`, 14),
      DisplayText.midEllipsis(`aaaaa😀bbbb${"c".repeat(20)}`, 14),
      DisplayText.endEllipsis("ab👩‍👩‍👧cdefgh", 5),
      DisplayText.endEllipsis("数据库查询", 5),
    ]).toEqual(["aaaaaaaaaaa😀…", "aaaaaaaaaaa…", "…😀aaaaaaaaaaa", "aaaaa😀…cccccc", "ab👩‍👩‍👧…", "数据…"])
  })

  test("text that fits is unchanged, and no room leaves nothing", () => {
    expect([
      DisplayText.endEllipsis("db.query", 8),
      DisplayText.startEllipsis("db.query", 8),
      DisplayText.midEllipsis("db.query", 8),
      DisplayText.endEllipsis("db.query", 0),
      DisplayText.startEllipsis("db.query", 0),
      DisplayText.midEllipsis("db.query", 1),
    ]).toEqual(["db.query", "db.query", "db.query", "", "", "…"])
  })

  test("padding counts cells, so a column holding an emoji stays as wide as the others", () => {
    expect([
      DisplayText.padEndToCells("a😀", 5),
      DisplayText.padStartToCells("数", 4),
      DisplayText.padEndToCells("too wide", 3),
    ]).toEqual(["a😀  ", "  数", "too wide"])
  })
})

const lengths = [1, 2, 3, 7, 12, 40]

const texts = [
  "",
  "a",
  "Error: demo defect: stock went negative\n    at restock (debuggee.ts:15:10)",
  "数据库查询😀👩‍👩‍👧 mixed widths and a verylongwordthatcannotfitanywhere",
  "tab\tand\u0007bell and line\u2028separator",
  "x".repeat(300),
]

const plain = (rows: ReadonlyArray<string>): ReadonlyArray<string> => rows

describe("display-text wrapping", () => {
  test("wrapCells keeps every printable character in order, one source line per run of rows", () => {
    expect(plain(DisplayText.wrapCells("ab\ncdef", 2))).toEqual(["ab", "cd", "ef"])
    expect(plain(DisplayText.wrapCells("😀😀😀", 3))).toEqual(["😀", "😀", "😀"])
    expect(plain(DisplayText.wrapCells("a\tb", 5))).toEqual(["a b"])
  })

  test("no wrapped row is wider than its cells, unless one character alone is wider", () => {
    const tooWide = Array.flatMap(texts, (text) =>
      Array.flatMap(lengths, (cells) =>
        Function.pipe(
          [...DisplayText.wrapCells(text, cells), ...DisplayText.wrapWords(text, cells)],
          Array.filter((row) => DisplayText.cellWidth(row) > Math.max(cells, 2)),
          Array.map((row) => `${cells}: ${row}`),
        ),
      ),
    )

    expect(tooWide).toEqual([])
  })

  test("wrapWords breaks at spaces and inside a word only when the word alone is wider", () => {
    expect(plain(DisplayText.wrapWords("pause to inspect the services", 12))).toEqual([
      "pause to",
      "inspect the",
      "services",
    ])
    expect(plain(DisplayText.wrapWords("abcdefgh ij", 4))).toEqual(["abcd", "efgh", "ij"])
  })

  test("wrapPhrases keeps a phrase whole where it fits, so bun --inspect never splits", () => {
    expect(
      plain(
        DisplayText.wrapPhrases(
          ["Start your program with", "node --inspect", "or", "bun --inspect,", "then attach."],
          30,
        ),
      ),
    ).toEqual(["Start your program with", "node --inspect or", "bun --inspect, then attach."])
  })

  test("firstLine stops at any line break", () => {
    expect(Array.map(["a\nb", "a\r\nb", "a\u2028b", "ab"], DisplayText.firstLine)).toEqual(["a", "a", "a", "ab"])
  })
})

const hexId = (length: number, seed: number) =>
  Array.join(
    Array.makeBy(length, (index) => "0123456789abcdef"[(seed * 7 + index * 13) % 16] ?? "0"),
    "",
  )

const family = "👨\u200d👩\u200d👧\u200d👦"

const accented = (base: string, marks: number, mark = "\u0301") => `${base}${mark.repeat(marks)}`

const beyondMaxLength = {
  oneToken: `${accented("a", 511)}TAIL`,
  crossing: `trace ${accented("x", 300)} span ${accented("y", 300, "\u0300")} end`,
  joined: `${accented("a", 100)} ${family.repeat(38)}`,
}

const values = [
  ...Object.values(beyondMaxLength),
  hexId(32, 1),
  `trace ${hexId(32, 2)} · span ${hexId(16, 3)}`,
  "0 ended · 12 failed (8.33% of ended) · 1,234 running",
  "p50 ≤119ms · p95 ≤1.23s · p99 = max 9.87s",
  "/home/someone/projects/shop/src/payment/authorize.ts:84:12",
  "a defect at authorize.ts:84:12 · paused (other)",
  "-1.50ms+  LAST SEEN",
  "注文 を 処理 しました 😀 order 12345 handled",
  "  leading and   repeated   spaces  ",
  "word",
]

const keptPart = (shown: string) => shown.replace(/ ?…$/u, "")

const tokensOf = (text: string) =>
  Function.pipe(
    text,
    String.split(/\s+/u),
    Array.filter((token) => token !== ""),
  )

const isSoundCut = (value: string, shown: string, cells: number) => {
  const kept = keptPart(shown)
  const fits = DisplayText.cellWidth(shown) <= cells && shown.length <= 512
  const whole = shown === value
  const atBoundary = value.startsWith(kept) && (kept === "" || /^[\s·]/u.test(value.slice(kept.length)))
  const marked = shown.endsWith("…") && atBoundary

  return fits && (whole || marked || (cells === 0 && shown === ""))
}

describe("tokenEllipsis", () => {
  test("cuts after the last whole token that fits and marks the cut, or shows only the mark", () => {
    const shown: ReadonlyArray<string> = [
      DisplayText.tokenEllipsis("0 ended · 12 failed · 1,234 running", 22),
      DisplayText.tokenEllipsis("0 ended · 12 failed · 1,234 running", 20),
      DisplayText.tokenEllipsis("0 ended · 12 failed · 1,234 running", 8),
      DisplayText.tokenEllipsis(`trace ${hexId(32, 2)}`, 30),
      DisplayText.tokenEllipsis(hexId(32, 1), 31),
      DisplayText.tokenEllipsis("word", 4),
      DisplayText.tokenEllipsis("word", 0),
    ]

    expect(shown).toEqual(["0 ended · 12 failed …", "0 ended …", "0 …", "trace …", "…", "word", ""])
  })

  test("a value longer than 512 characters is cut between whole tokens and marked, even where every cell would fit", () => {
    const shown: ReadonlyArray<string> = [
      DisplayText.tokenEllipsis(beyondMaxLength.oneToken, 76),
      DisplayText.tokenEllipsis(beyondMaxLength.crossing, 76),
      DisplayText.tokenEllipsis(beyondMaxLength.joined, 80),
    ]

    expect(Array.map(Object.values(beyondMaxLength), (value) => [value.length, DisplayText.cellWidth(value)])).toEqual([
      [516, 5],
      [618, 18],
      [520, 78],
    ])
    expect(shown).toEqual(["…", `trace ${accented("x", 300)} span …`, `${accented("a", 100)} …`])
  })

  test("a cut never keeps part of a character that joins the text on both sides of a space", () => {
    const shown: ReadonlyArray<string> = [
      DisplayText.tokenEllipsis("abc\u0600 \u0301xyz", 6),
      DisplayText.tokenEllipsis("safe abc\u0600 \u0301xyz", 10),
      DisplayText.tokenEllipsis("abc\u0600\u00a0\u0301xyz", 6),
      DisplayText.tokenEllipsis("abc\u0600 \u200dxyz", 6),
    ]

    expect(shown).toEqual(["…", "safe …", "…", "…"])
  })

  test("a whitespace run reaching past 512 characters still ends a segment when a middle dot follows it", () => {
    const tokens = "ab ".repeat(170)

    const shown: string = DisplayText.tokenEllipsis(`${tokens}${" ".repeat(1000)}· tail`, 600)

    expect(shown).toBe(`${tokens.trimEnd()} …`)
  })

  it.live("a run of 100,000 whitespace characters is fitted in milliseconds, not seconds", () =>
    Effect.gen(function* () {
      const units = 100_000

      const runs = {
        spaces: `head${" ".repeat(units)}tail`,
        controls: `head${"\u0001".repeat(units)}tail`,
        beforeADot: `head${" ".repeat(units)}· tail`,
        mixed: `head${" \t\u00a0\u2003\n".repeat(units / 5)}tail`,
      }

      const timed = yield* Effect.forEach(
        Record.toEntries(runs),
        Effect.fnUntraced(function* ([name, value]) {
          const start = yield* Clock.monotonicTimeNanos
          const shown: string = DisplayText.tokenEllipsis(value, 76)
          const end = yield* Clock.monotonicTimeNanos

          return { name, shown, slow: end - start > 100_000_000n }
        }),
        { concurrency: 1 },
      )

      expect(timed).toEqual([
        { name: "spaces", shown: "head …", slow: false },
        { name: "controls", shown: "head …", slow: false },
        { name: "beforeADot", shown: "head …", slow: false },
        { name: "mixed", shown: "head …", slow: false },
      ])
    }),
  )

  test("at every width it fits, and what it keeps is the text up to a token boundary", () => {
    const broken = Array.flatMap(values, (value) =>
      Function.pipe(
        Array.range(0, 80),
        Array.map((cells) => ({ cells, shown: DisplayText.tokenEllipsis(value, cells) })),
        Array.filter((cut) => !isSoundCut(value, cut.shown, cut.cells)),
        Array.map((cut) => `${cut.cells}: ${jsonLiteral(cut.shown)}`),
      ),
    )

    expect(broken).toEqual([])
  })

  test("every token it keeps is a whole token of the text, so no number or id is ever cut", () => {
    const cut = Array.flatMap(values, (value) =>
      Array.flatMap(Array.range(0, 80), (cells) =>
        Array.filter(
          tokensOf(keptPart(DisplayText.tokenEllipsis(value, cells))),
          (token) => !tokensOf(value).includes(token),
        ),
      ),
    )

    expect(cut).toEqual([])
  })
})

describe("labelText", () => {
  test("keeps a label of up to 128 characters, made printable", () => {
    const shown: ReadonlyArray<string> = [DisplayText.labelText("tui:efftui@4242"), DisplayText.labelText("tui:a\nb")]

    expect([...shown, DisplayText.labelText(`tui:${"x".repeat(124)}`).length]).toEqual([
      "tui:efftui@4242",
      "tui:a b",
      128,
    ])
  })

  test("cuts a longer label to the whole characters that fit in 127 and marks the cut", () => {
    const shown: ReadonlyArray<string> = [
      DisplayText.labelText(`tui:${"x".repeat(200)}`),
      DisplayText.labelText(`tui:e${"\u0301".repeat(800)}`),
    ]

    expect(shown).toEqual([`tui:${"x".repeat(123)}…`, "tui:…"])
  })
})
