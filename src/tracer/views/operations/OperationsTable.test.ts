import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Option from "effect/Option"

import { QuantileEstimate } from "@efftui/tracer/DurationBuckets.ts"
import { operations } from "@efftui/tracer/OperationStats.ts"
import type { Latency, Operation } from "@efftui/tracer/OperationStats.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { ingestReported, span, spansBeyondAnyNumber, succeededBetween } from "@efftui/tracer/fixtures.ts"

import {
  defaultSort,
  headerRow,
  longestTotal,
  nextSort,
  reversed,
  rowText,
  sorted,
  tableLayout,
  tableRow,
} from "./OperationsTable.ts"
import type { Segment } from "./OperationsTable.ts"

const bound = (nanos: number) => QuantileEstimate.AtMost({ nanos })

const latency = (figures: Partial<Latency> = {}): Option.Option<Latency> =>
  Option.some({
    ended: 1,
    min: 1_000_000,
    max: 1_000_000,
    total: 1_000_000,
    self: 1_000_000,
    p50: QuantileEstimate.Longest({ nanos: 1_000_000 }),
    p95: QuantileEstimate.Longest({ nanos: 1_000_000 }),
    p99: QuantileEstimate.Longest({ nanos: 1_000_000 }),
    ...figures,
  })

const operation = (name: string, figures: Partial<Operation> = {}): Operation => ({
  name,
  count: 1,
  running: 0,
  lastSeen: 0,
  failed: 0,
  latency: latency(),
  ...figures,
})

const query = operation("db.query", {
  count: 24,
  running: 2,
  failed: 3,
  latency: latency({
    ended: 22,
    min: 2_100_000,
    p50: bound(12_300_000),
    p95: QuantileEstimate.Longest({ nanos: 58_200_000 }),
    p99: QuantileEstimate.Longest({ nanos: 58_200_000 }),
    max: 58_200_000,
    total: 731_000_000,
    self: 700_000_000,
  }),
})

const render = operation("render", { latency: latency({ total: 91_375_000 }) })

const busy = operation("busy", { running: 1, latency: Option.none() })

const textOf = (segments: ReadonlyArray<Segment>) =>
  Array.join(
    Array.map(segments, ({ text }) => text),
    "",
  )

describe("OperationsTable.tableLayout", () => {
  test("at 50 cells the name, count, err%, p50, p95 and total fit with a 2 cell bar", () => {
    expect([tableLayout({ width: 50, widestName: 8 }), tableLayout({ width: 50, widestName: 21 })]).toEqual([
      { nameWidth: 13, columns: ["count", "errors", "p50", "p95", "total"], barWidth: 2 },
      { nameWidth: 13, columns: ["count", "errors", "p50", "p95", "total"], barWidth: 2 },
    ])
  })

  test("columns drop from the right as the width shrinks, and the name keeps 13 cells", () => {
    expect([
      tableLayout({ width: 46, widestName: 8 }).columns,
      tableLayout({ width: 29, widestName: 8 }).columns,
      tableLayout({ width: 10, widestName: 8 }),
    ]).toEqual([["count", "errors", "p50", "p95"], ["count", "errors"], { nameWidth: 10, columns: [], barWidth: 0 }])
  })

  test("a wide pane fits the name to the longest one and gives the bar the rest", () => {
    expect(tableLayout({ width: 108, widestName: 21 })).toEqual({
      nameWidth: 22,
      columns: ["count", "errors", "p50", "p95", "total", "self", "max", "running"],
      barWidth: 29,
    })
  })

  test("the name takes 13 to 32 cells and the bar at most 40", () => {
    expect([
      tableLayout({ width: 108, widestName: 4 }),
      tableLayout({ width: 108, widestName: 60 }),
      tableLayout({ width: 160, widestName: 60 }),
    ]).toEqual([
      { nameWidth: 13, columns: ["count", "errors", "p50", "p95", "total", "self", "max", "running"], barWidth: 38 },
      { nameWidth: 32, columns: ["count", "errors", "p50", "p95", "total", "self", "max", "running"], barWidth: 19 },
      { nameWidth: 32, columns: ["count", "errors", "p50", "p95", "total", "self", "max", "running"], barWidth: 40 },
    ])
  })
})

describe("OperationsTable rows", () => {
  test("a row right-aligns each value under its title, marks a bucket bound with ≤ and draws the total as a bar", () => {
    const layout = tableLayout({ width: 50, widestName: 8 })

    expect([
      textOf(headerRow(layout, defaultSort)),
      textOf(tableRow(query, layout, 731_000_000)),
      textOf(tableRow(render, layout, 731_000_000)),
      textOf(tableRow(busy, layout, 731_000_000)),
    ]).toEqual([
      "name          count err%     p50     p95  total   ",
      "db.query         24  14% ≤12.3ms  58.2ms  731ms ██",
      "render            1   0%  1.00ms  1.00ms 91.4ms ▎ ",
      "busy              1    –       –       –      –   ",
    ])
  })

  test("durations no number holds read —, a span ending before it starts reads negative, and neither draws a bar", () => {
    const tree = Array.reduce(
      [
        ...spansBeyondAnyNumber,
        span({ spanId: "neg", traceId: "trace-4", name: "neg", status: succeededBetween("5000000000", "0") }),
      ],
      SpanTree.empty,
      ingestReported,
    )

    const rows = sorted(operations(tree))(defaultSort)

    expect(
      Array.map(rows, (row) => textOf(tableRow(row, tableLayout({ width: 78, widestName: 8 }), longestTotal(rows)))),
    ).toEqual([
      "endless           1   0%       —       —      —      —      —       0         ",
      "neg               1   0%  -5.00s  -5.00s -5.00s -5.00s -5.00s       0         ",
      "skewed            2   0%    ≤1ns       —      —      —      —       0         ",
      "ancient           1    –       –       –      –      –      –       1         ",
    ])
  })

  test("a name longer than its column ends in an ellipsis", () => {
    expect(
      textOf(tableRow(operation("demo.db.query.slow"), tableLayout({ width: 24, widestName: 18 }), 1_000_000)),
    ).toBe("demo.db.quer…     1   0%")
  })

  test("a name cut at an emoji keeps it whole or drops it, and the columns after it stay in place", () => {
    expect([
      textOf(
        tableRow(
          operation(`${"a".repeat(10)}😀${"b".repeat(40)}`),
          tableLayout({ width: 24, widestName: 52 }),
          1_000_000,
        ),
      ),
      textOf(
        tableRow(
          operation(`${"a".repeat(11)}😀${"b".repeat(40)}`),
          tableLayout({ width: 24, widestName: 53 }),
          1_000_000,
        ),
      ),
      textOf(tableRow(operation("a😀"), tableLayout({ width: 24, widestName: 3 }), 1_000_000)),
    ]).toEqual(["aaaaaaaaaa😀…     1   0%", "aaaaaaaaaaa…      1   0%", "a😀               1   0%"])
  })

  test("the sorted column's title is in the accent colour and the rest are muted", () => {
    const header = headerRow(tableLayout({ width: 50, widestName: 8 }), { column: "p95", direction: "descending" })

    expect(Array.map(header, ({ text, fg }) => [text.trim(), fg])).toEqual([
      ["name", "muted"],
      ["count", "muted"],
      ["err%", "muted"],
      ["p50", "muted"],
      ["p95", "accent"],
      ["total", "muted"],
      ["", "muted"],
    ])
  })

  test("a failing operation's error rate is drawn in the error colour and a running count in the running colour", () => {
    const inks = Array.map(tableRow(query, tableLayout({ width: 108, widestName: 8 }), 731_000_000), ({ text, fg }) => [
      text.trim(),
      fg,
    ])

    expect([inks[2], inks[8]]).toEqual([
      ["14%", "error"],
      ["2", "running"],
    ])
  })

  test("the copied text names every figure of the row, with ended, failed, p99 and min beside the columns", () => {
    expect(rowText(query)).toBe(
      "db.query  count 24  ended 22  failed 3  err% 14%  p50 ≤12.3ms  p95 58.2ms  p99 58.2ms  min 2.10ms  max 58.2ms  total 731ms  self 700ms  running 2",
    )
  })
})

describe("OperationsTable sorting", () => {
  test("the default sort puts the longest total first and an operation with no total last", () => {
    expect(Array.map(sorted([busy, render, query])(defaultSort), ({ name }) => name)).toEqual([
      "db.query",
      "render",
      "busy",
    ])
  })

  test("s steps through the shown columns, each in its own direction, and wraps from the last to the name", () => {
    const layout = tableLayout({ width: 48, widestName: 8 })

    expect([
      nextSort(defaultSort, layout),
      nextSort({ column: "name", direction: "ascending" }, layout),
      nextSort({ column: "max", direction: "descending" }, layout),
    ]).toEqual([
      { column: "name", direction: "ascending" },
      { column: "count", direction: "descending" },
      { column: "name", direction: "ascending" },
    ])
  })

  test("reversing the sort turns the order around", () => {
    expect(Array.map(sorted([busy, render, query])(reversed(defaultSort)), ({ name }) => name)).toEqual([
      "busy",
      "render",
      "db.query",
    ])
  })
})
