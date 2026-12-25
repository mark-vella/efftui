import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import type * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Random from "effect/Random"

import { it } from "@efftui/testing/effect-test.ts"
import * as Details from "@efftui/ui/details.ts"
import { cellWidth } from "@efftui/ui/display-text.ts"

import * as SpanTree from "./SpanTree.ts"
import { spanDetails } from "./details.ts"
import {
  dieReason,
  externalSpanJson,
  failedWith,
  failReason,
  someParent,
  span,
  startedAt,
  ingestReported,
  wireJson,
} from "./fixtures.ts"

const treeOf = (messages: ReadonlyArray<SpanTree.Telemetry>) => Array.reduce(messages, SpanTree.empty, ingestReported)

const lineText = Details.DetailLine.$match({
  Title: ({ text }) => text,
  Heading: ({ text }) => `# ${text}`,
  Text: ({ text }) => text,
  Fact: ({ label, value }) => `${label}: ${value}`,
  Hint: ({ text, action }) => `${text} · <key> ${action}`,
  Blank: () => "",
})

const fullOf = (tree: SpanTree.SpanTree, spanId: string, now = 0n) =>
  Option.map(spanDetails(tree, spanId, now), (view) => Array.map(view.full, lineText))

describe("spanDetails", () => {
  test("a failure lists every error and defect of its cause, and its outcome line names each error once", () => {
    const tree = treeOf([
      span({
        spanId: "pay",
        name: "Payment.authorize",
        status: failedWith("0", "2000000", [
          failReason("PaymentDeclined", "insufficient funds"),
          failReason("PaymentDeclined", "card expired"),
          dieReason("TypeError", "amount is undefined"),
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
    const tree = treeOf([span({ spanId: "busy", name: "busy", status: startedAt("1000") })])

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
    const tree = treeOf([span({ spanId: "child", name: "child", parent: someParent(externalSpanJson("remote")) })])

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

        const broken = Array.flatMap(Array.zip(values, columns), ([value, width]) => {
          const shown = fittedNote(value, width)

          return lawHolds(value, width, shown) ? [] : [{ value, width, shown }]
        })

        expect(Array.filter(values, (value) => value.length > 512).length).toBeGreaterThan(300)
        expect(broken).toEqual([])
      }),
  )
})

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
  Details.DetailLine.$is("Fact")(line) && line.label === "note"

const fittedNote = (value: string, columns: number) => {
  const view = Option.getOrThrow(
    spanDetails(treeOf([span({ spanId: "s", name: "s", attributes: wireJson([["note", value]]) })]), "s", 0n),
  )

  const note = Option.getOrThrow(Array.findFirst(view.full, isNote))

  return Details.fittedFact(note.label, note.value, Details.factLabelCells(view.full, columns), columns)
}

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" })

const blank = /^\s+$/u

const lawHolds = (value: string, columns: number, shown: { readonly label: string; readonly value: string }) => {
  const printable = value.replaceAll(/\p{Cc}/gu, " ")
  const room = Math.max(columns - cellWidth(shown.label), 0)
  const fits = cellWidth(shown.value) <= room && shown.value.length <= 512

  const characters = Array.map(Array.fromIterable(graphemes.segment(printable)), ({ segment, index }) => ({
    segment,
    index,
  }))

  const kept = shown.value.endsWith(" …") ? shown.value.slice(0, -2) : ""
  const next = Array.findFirst(characters, ({ index }) => index === kept.length)
  const last = Array.findLast(characters, ({ index }) => index < kept.length)

  const cutAtBoundary =
    kept !== "" &&
    printable.startsWith(kept) &&
    Option.exists(next, ({ segment }) => blank.test(segment)) &&
    Option.exists(last, ({ segment }) => !blank.test(segment))

  const allowed = shown.value === printable || shown.value === "…" || cutAtBoundary || (shown.value === "" && room < 1)

  return fits && allowed
}
