import { expect, test } from "bun:test"
import * as Array from "effect/Array"
import type * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Random from "effect/Random"

import { it } from "@efftui/testing/effect-test.ts"
import * as Details from "@efftui/ui/details.ts"
import { cellWidth } from "@efftui/ui/display-text.ts"

import * as SpanTree from "./SpanTree.ts"
import { spanDetails } from "./details.ts"
import * as Fixtures from "./fixtures.ts"

const isFactLine = Details.DetailLine.$is("Fact")

const treeOf = (messages: ReadonlyArray<SpanTree.Telemetry>) =>
  Array.reduce(messages, SpanTree.empty, Fixtures.ingestReported)

const lineText = Details.DetailLine.$match({
  Title: (title) => title.text,
  Heading: (heading) => `# ${heading.text}`,
  Text: (line) => line.text,
  Fact: (fact) => `${fact.label}: ${fact.value}`,
  Hint: (hint) => `${hint.text} · <key> ${hint.action}`,
  Blank: () => "",
})

const fullOf = (tree: SpanTree.SpanTree, spanId: string, now = 0n) =>
  Option.map(spanDetails(tree, spanId, now), (view) => Array.map(view.full, lineText))

test("a failure lists every error and defect of its cause, and its outcome line names each error once", () => {
  const tree = treeOf([
    Fixtures.span({
      spanId: "pay",
      name: "Payment.authorize",
      status: Fixtures.failedWith("0", "2000000", [
        Fixtures.failReason("PaymentDeclined", "insufficient funds"),
        Fixtures.failReason("PaymentDeclined", "card expired"),
        Fixtures.dieReason("TypeError", "amount is undefined"),
      ]),
    }),
  ])

  expect(Option.map(fullOf(tree, "pay"), (lines) => Array.take(lines, 7))).toEqual(
    Option.some([
      "Payment.authorize",
      "FAILED · 2.00ms · PaymentDeclined, TypeError",
      "",
      "# Outcome",
      "PaymentDeclined: insufficient funds",
      "PaymentDeclined: card expired",
      "TypeError: amount is undefined",
    ]),
  )
})

test("a running span reads its time so far and has no outcome or comparison yet", () => {
  const tree = treeOf([Fixtures.span({ spanId: "busy", name: "busy", status: Fixtures.startedAt("1000") })])

  expect(Option.map(fullOf(tree, "busy", 2_001_000n), (lines) => Array.take(lines, 9))).toEqual(
    Option.some([
      "busy",
      "RUNNING · 2.00ms+",
      "",
      "# Outcome",
      "running, no outcome yet",
      "",
      "# Compared with the same name",
      "running, no comparison yet",
      "",
    ]),
  )
})

test("an external parent says its outcome is not sent and names no parent of its own", () => {
  const tree = treeOf([
    Fixtures.span({
      spanId: "child",
      name: "child",
      parent: Fixtures.someParent(Fixtures.externalSpanJson("remote")),
    }),
  ])

  expect(Option.map(fullOf(tree, "remote"), (lines) => Array.filter(lines, (line) => line !== ""))).toEqual(
    Option.some([
      "External Span",
      "EXTERNAL",
      "# Outcome",
      "external span: outcome not sent",
      "# Compared with the same name",
      "external, no comparison",
      "# Identity",
      "location: not sent",
      "trace: trace-1",
      "span: remote",
      "parent: none, a root span",
    ]),
  )
})

test("a span the tree no longer holds has no details", () => {
  expect(spanDetails(SpanTree.empty, "gone", 0n)).toEqual(Option.none())
})

it.effect(
  "a value is fitted to its details line whole, as the mark alone, or cut after a whole token and character",
  () =>
    Effect.gen(function* () {
      const values = yield* Effect.forEach(Array.range(1, 1500), () => generatedValue, { concurrency: 1 }).pipe(
        Random.withSeed("U6-fit"),
      )

      const columns = yield* Effect.forEach(values, () => Random.nextIntBetween(0, 600), { concurrency: 1 }).pipe(
        Random.withSeed("U6-cols"),
      )

      const broken = Function.pipe(
        values,
        Array.zip(columns),
        Array.map(([value, width]) => ({ value, width, shown: fittedNote(value, width) })),
        Array.filter((fitted) => !lawHolds(fitted.value, fitted.width, fitted.shown)),
      )

      expect(Array.filter(values, (value) => value.length > 512).length).toBeGreaterThan(300)
      expect(broken).toEqual([])
    }),
)

const family = "\u{1F468}\u200d\u{1F469}\u200d\u{1F467}"

const atoms = [
  "a",
  "Z",
  "7",
  "id-42",
  " ",
  "  ",
  "\t",
  "\u00a0",
  "\u2003",
  "·",
  " · ",
  "\u0600",
  "\u0600 \u0301",
  "\u0600\u00a0\u200d",
  "\u0301",
  "\u200d",
  family,
  "数据",
  "\u{1F600}",
  "\u0007",
  "\u001b",
  "\u007f",
]

const runs = ["\u0301", " ", "x", "\u0001"]

const longRun = Effect.gen(function* () {
  const run = yield* Random.choice(runs)
  const length = yield* Random.nextIntBetween(1, 600)

  return run.repeat(length)
})

const generatedPiece = Effect.gen(function* () {
  const roll = yield* Random.nextIntBetween(0, 9)

  return yield* roll === 0 ? longRun : Random.choice(atoms)
})

const generatedValue = Effect.gen(function* () {
  const count = yield* Random.nextIntBetween(1, 160)
  const pieces = yield* Effect.forEach(Array.range(1, count), () => generatedPiece, { concurrency: 1 })

  return Array.join(pieces, "")
})

const isNote = (line: Details.DetailLine): line is Data.TaggedEnum.Value<Details.DetailLine, "Fact"> =>
  isFactLine(line) && line.label === "note"

const fittedNote = (value: string, columns: number) => {
  const view = Option.getOrThrow(
    spanDetails(
      treeOf([Fixtures.span({ spanId: "s", name: "s", attributes: Fixtures.wireJson([["note", value]]) })]),
      "s",
      0n,
    ),
  )

  const note = Function.pipe(view.full, Array.findFirst(isNote), Option.getOrThrow)

  return Details.fittedFact(note.label, note.value, Details.factLabelCells(view.full, columns), columns)
}

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" })

const blank = /^\s+$/u

const lawHolds = (value: string, columns: number, shown: { readonly label: string; readonly value: string }) => {
  const printable = value.replaceAll(/\p{Cc}/gu, " ")
  const room = Math.max(columns - cellWidth(shown.label), 0)
  const fits = cellWidth(shown.value) <= room && shown.value.length <= 512

  const characters = Array.map(Array.fromIterable(graphemes.segment(printable)), (grapheme) => ({
    segment: grapheme.segment,
    index: grapheme.index,
  }))

  const kept = shown.value.endsWith(" …") ? shown.value.slice(0, -2) : ""
  const maybeNext = Array.findFirst(characters, (character) => character.index === kept.length)
  const maybeLast = Array.findLast(characters, (character) => character.index < kept.length)

  const cutAtBoundary =
    kept !== "" &&
    printable.startsWith(kept) &&
    Option.exists(maybeNext, (character) => blank.test(character.segment)) &&
    Option.exists(maybeLast, (character) => !blank.test(character.segment))

  const allowed = shown.value === printable || shown.value === "…" || cutAtBoundary || (shown.value === "" && room < 1)

  return fits && allowed
}
