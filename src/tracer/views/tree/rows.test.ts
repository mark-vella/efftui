import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as HashSet from "effect/HashSet"

import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import {
  beyondAnyNumber,
  externalSpanJson,
  failedBetween,
  someParent,
  span,
  spanEvent,
  spanJson,
  startedAt,
  succeededBetween,
  ingestReported,
} from "@efftui/tracer/fixtures.ts"
import { durationText, outcomeOf } from "@efftui/tracer/span-text.ts"
import { cellWidth } from "@efftui/ui/display-text.ts"

import { summaryLine, tracerRows } from "./rows.ts"
import type { TracerRow } from "./rows.ts"

const markers = { collapsed: "▸", expanded: "▾", leaf: "·" } as const

const outline = (rows: ReadonlyArray<TracerRow>, now = 0n) =>
  Array.map(rows, (row) => {
    const duration = durationText(row.status, now)

    return `${"  ".repeat(row.depth)}${markers[row.expansion]} ${row.label}${duration === "" ? "" : `  ${duration}`} (${outcomeOf(row.status)})`
  })

const build = (messages: ReadonlyArray<SpanTree.Telemetry>) => Array.reduce(messages, SpanTree.empty, ingestReported)

const rootJson = spanJson({ spanId: "root", name: "request" })

const request = [
  span({
    spanId: "query",
    name: "db.query",
    status: failedBetween("2000", "12000", "boom"),
    parent: someParent(rootJson),
  }),
  span({ spanId: "render", name: "render", status: startedAt("3000"), parent: someParent(rootJson) }),
  span({
    spanId: "root",
    name: "request",
    status: succeededBetween("1000", "3501000"),
    attributes: `[["http.route","/orders"],["request.id",7]]`,
  }),
  spanEvent("root", "request received", "1500"),
]

describe("tracerRows", () => {
  test("collapsed roots show their name, duration and outcome, newest first, and a span without children is a leaf", () => {
    const tree = build([
      span({ spanId: "fast", name: "fast", status: succeededBetween("1000", "1999") }),
      span({ spanId: "micro", name: "micro", status: succeededBetween("1000", "2500") }),
      span({ spanId: "slow", name: "slow", status: failedBetween("1000", "2000001000", "late") }),
      span({ spanId: "busy", name: "busy", status: startedAt("1000") }),
      span({ spanId: "child", name: "child", parent: someParent(externalSpanJson("remote")) }),
    ])

    expect(outline(tracerRows(tree, HashSet.empty()), 4000n)).toEqual([
      "▸ External Span (external)",
      "· busy  3.00µs+ (running)",
      "· slow  2.00s (failed)",
      "· micro  1.50µs (succeeded)",
      "· fast  999ns (succeeded)",
    ])
  })

  test("an expanded span lists only its child spans, newest first; its ids, attributes and events are not rows", () => {
    expect(outline(tracerRows(build(request), HashSet.make("root")), 5000n)).toEqual([
      "▾ request  3.50ms (succeeded)",
      "  · render  2.00µs+ (running)",
      "  · db.query  10.00µs (failed)",
    ])
  })

  test("a running span's time so far grows with now and never reads below zero", () => {
    const tree = build([span({ spanId: "busy", name: "busy", status: startedAt("1000") })])

    expect([
      outline(tracerRows(tree, HashSet.empty()), 0n),
      outline(tracerRows(tree, HashSet.empty()), 2_001_000n),
    ]).toEqual([["· busy  0ns+ (running)"], ["· busy  2.00ms+ (running)"]])
  })

  test("line breaks and control characters in a name become spaces", () => {
    const tree = build([span({ spanId: "odd", name: String.raw`two\nlines\u001b[2J` })])

    expect(outline(tracerRows(tree, HashSet.empty()), 1000n)).toEqual(["· two lines [2J  0ns+ (running)"])
  })

  test("a span too long for a number to hold shows a dash for its duration", () => {
    const tree = build([span({ spanId: "endless", name: "endless", status: succeededBetween("0", beyondAnyNumber) })])

    expect(outline(tracerRows(tree, HashSet.empty()))).toEqual(["· endless  — (succeeded)"])
  })

  test("a 600 character name shows only its first 512 characters", () => {
    const kept = "x".repeat(512)
    const tree = build([span({ spanId: "long", name: `${kept}${"y".repeat(88)}`, status: succeededBetween("0", "1") })])

    expect(outline(tracerRows(tree, HashSet.empty()))).toEqual([`· ${kept}  1ns (succeeded)`])
  })
})

const tokens = (text: string) => text.split(" ").filter((token) => token !== "" && token !== "…")

describe("rows.summaryLine", () => {
  const counts = { traces: 190, reported: 3887, running: 10, lastSeen: 7, ended: 3870, failed: 71 }

  test("drops to shorter words, then the population label, before it cuts anything", () => {
    const shown: ReadonlyArray<string> = Array.map([90, 80, 70, 40], (columns) => summaryLine(counts, columns))

    expect(shown).toEqual([
      "all clients · 190 traces · 3887 spans · 71 failed · 10 running · 7 last seen running",
      "all clients · 190 traces · 3887 spans · 71 failed · 10 running · 7 last seen",
      "190 traces · 3887 spans · 71 failed · 10 running · 7 last seen",
      "190 traces · 3887 spans · 71 failed …",
    ])
  })

  test("fits every width and keeps each count whole, with or without last seen spans", () => {
    const full = (shown: typeof counts) => tokens(summaryLine(shown, Infinity))

    const broken = Array.flatMap(
      [counts, { ...counts, lastSeen: 0 }, { ...counts, traces: 1, reported: 123_456 }],
      (shown) =>
        Array.flatMap(Array.range(1, 100), (columns) => {
          const line = summaryLine(shown, columns)

          return cellWidth(line) <= columns && tokens(line).every((token) => full(shown).includes(token))
            ? []
            : [`${columns}: ${line}`]
        }),
    )

    expect(broken).toEqual([])
  })
})
