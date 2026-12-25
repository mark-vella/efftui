import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"

import { QuantileEstimate } from "@efftui/tracer/DurationBuckets.ts"
import * as OperationStats from "@efftui/tracer/OperationStats.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import * as Fixtures from "@efftui/tracer/fixtures.ts"

import * as OperationsTable from "./OperationsTable.ts"

const bound = (nanos: number) => QuantileEstimate.AtMost({ nanos })

const latency = (figures: Partial<OperationStats.Latency> = {}): Option.Option<OperationStats.Latency> =>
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

const operation = (name: string, figures: Partial<OperationStats.Operation> = {}): OperationStats.Operation => ({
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

const textOf = (segments: ReadonlyArray<OperationsTable.Segment>) =>
  Function.pipe(
    segments,
    Array.map((segment) => segment.text),
    Array.join(""),
  )

describe("OperationsTable.tableLayout", () => {
  test("at 50 cells the name, count, err%, p50, p95 and total fit with a 2 cell bar", () => {
    expect([
      OperationsTable.tableLayout({ width: 50, widestName: 8 }),
      OperationsTable.tableLayout({ width: 50, widestName: 21 }),
    ]).toEqual([
      { nameWidth: 13, columns: ["count", "errors", "p50", "p95", "total"], barWidth: 2 },
      { nameWidth: 13, columns: ["count", "errors", "p50", "p95", "total"], barWidth: 2 },
    ])
  })

  test("columns drop from the right as the width shrinks, and the name keeps 13 cells", () => {
    expect([
      OperationsTable.tableLayout({ width: 46, widestName: 8 }).columns,
      OperationsTable.tableLayout({ width: 29, widestName: 8 }).columns,
      OperationsTable.tableLayout({ width: 10, widestName: 8 }),
    ]).toEqual([["count", "errors", "p50", "p95"], ["count", "errors"], { nameWidth: 10, columns: [], barWidth: 0 }])
  })

  test("a wide pane fits the name to the longest one and gives the bar the rest", () => {
    expect(OperationsTable.tableLayout({ width: 108, widestName: 21 })).toEqual({
      nameWidth: 22,
      columns: ["count", "errors", "p50", "p95", "total", "self", "max", "running"],
      barWidth: 29,
    })
  })

  test("the name takes 13 to 32 cells and the bar at most 40", () => {
    expect([
      OperationsTable.tableLayout({ width: 108, widestName: 4 }),
      OperationsTable.tableLayout({ width: 108, widestName: 60 }),
      OperationsTable.tableLayout({ width: 160, widestName: 60 }),
    ]).toEqual([
      { nameWidth: 13, columns: ["count", "errors", "p50", "p95", "total", "self", "max", "running"], barWidth: 38 },
      { nameWidth: 32, columns: ["count", "errors", "p50", "p95", "total", "self", "max", "running"], barWidth: 19 },
      { nameWidth: 32, columns: ["count", "errors", "p50", "p95", "total", "self", "max", "running"], barWidth: 40 },
    ])
  })
})

describe("OperationsTable rows", () => {
  test("a row right-aligns each value under its title, marks a bucket bound with ≤ and draws the total as a bar", () => {
    const layout = OperationsTable.tableLayout({ width: 50, widestName: 8 })

    expect([
      textOf(OperationsTable.headerRow(layout, OperationsTable.defaultSort)),
      textOf(OperationsTable.tableRow(query, layout, 731_000_000)),
      textOf(OperationsTable.tableRow(render, layout, 731_000_000)),
      textOf(OperationsTable.tableRow(busy, layout, 731_000_000)),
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
        ...Fixtures.spansBeyondAnyNumber,
        Fixtures.span({
          spanId: "neg",
          traceId: "trace-4",
          name: "neg",
          status: Fixtures.succeededBetween("5000000000", "0"),
        }),
      ],
      SpanTree.empty,
      Fixtures.ingestReported,
    )

    const rows = Function.pipe(OperationsTable.defaultSort, OperationsTable.sorted(OperationStats.operations(tree)))

    expect(
      Array.map(rows, (row) =>
        textOf(
          OperationsTable.tableRow(
            row,
            OperationsTable.tableLayout({ width: 78, widestName: 8 }),
            OperationsTable.longestTotal(rows),
          ),
        ),
      ),
    ).toEqual([
      "endless           1   0%       —       —      —      —      —       0         ",
      "neg               1   0%  -5.00s  -5.00s -5.00s -5.00s -5.00s       0         ",
      "skewed            2   0%    ≤1ns       —      —      —      —       0         ",
      "ancient           1    –       –       –      –      –      –       1         ",
    ])
  })

  test("a name longer than its column ends in an ellipsis", () => {
    expect(
      textOf(
        OperationsTable.tableRow(
          operation("demo.db.query.slow"),
          OperationsTable.tableLayout({ width: 24, widestName: 18 }),
          1_000_000,
        ),
      ),
    ).toBe("demo.db.quer…     1   0%")
  })

  test("a name cut at an emoji keeps it whole or drops it, and the columns after it stay in place", () => {
    expect([
      textOf(
        OperationsTable.tableRow(
          operation(`${"a".repeat(10)}😀${"b".repeat(40)}`),
          OperationsTable.tableLayout({ width: 24, widestName: 52 }),
          1_000_000,
        ),
      ),
      textOf(
        OperationsTable.tableRow(
          operation(`${"a".repeat(11)}😀${"b".repeat(40)}`),
          OperationsTable.tableLayout({ width: 24, widestName: 53 }),
          1_000_000,
        ),
      ),
      textOf(
        OperationsTable.tableRow(
          operation("a😀"),
          OperationsTable.tableLayout({ width: 24, widestName: 3 }),
          1_000_000,
        ),
      ),
    ]).toEqual(["aaaaaaaaaa😀…     1   0%", "aaaaaaaaaaa…      1   0%", "a😀               1   0%"])
  })

  test("the sorted column's title is in the accent colour and the rest are muted", () => {
    const header = OperationsTable.headerRow(OperationsTable.tableLayout({ width: 50, widestName: 8 }), {
      column: "p95",
      direction: "descending",
    })

    expect(Array.map(header, (segment) => [segment.text.trim(), segment.fg])).toEqual([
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
    const inks = Array.map(
      OperationsTable.tableRow(query, OperationsTable.tableLayout({ width: 108, widestName: 8 }), 731_000_000),
      (segment) => [segment.text.trim(), segment.fg],
    )

    expect([inks[2], inks[8]]).toEqual([
      ["14%", "error"],
      ["2", "running"],
    ])
  })

  test("the copied text names every figure of the row, with ended, failed, p99 and min beside the columns", () => {
    expect(OperationsTable.rowText(query)).toBe(
      "db.query  count 24  ended 22  failed 3  err% 14%  p50 ≤12.3ms  p95 58.2ms  p99 58.2ms  min 2.10ms  max 58.2ms  total 731ms  self 700ms  running 2",
    )
  })
})

describe("OperationsTable sorting", () => {
  test("the default sort puts the longest total first and an operation with no total last", () => {
    expect(
      Array.map(
        Function.pipe(OperationsTable.defaultSort, OperationsTable.sorted([busy, render, query])),
        (row) => row.name,
      ),
    ).toEqual(["db.query", "render", "busy"])
  })

  test("s steps through the shown columns, each in its own direction, and wraps from the last to the name", () => {
    const layout = OperationsTable.tableLayout({ width: 48, widestName: 8 })

    expect([
      OperationsTable.nextSort(OperationsTable.defaultSort, layout),
      OperationsTable.nextSort({ column: "name", direction: "ascending" }, layout),
      OperationsTable.nextSort({ column: "max", direction: "descending" }, layout),
    ]).toEqual([
      { column: "name", direction: "ascending" },
      { column: "count", direction: "descending" },
      { column: "name", direction: "ascending" },
    ])
  })

  test("reversing the sort turns the order around", () => {
    expect(
      Array.map(
        Function.pipe(
          OperationsTable.reversed(OperationsTable.defaultSort),
          OperationsTable.sorted([busy, render, query]),
        ),
        (row) => row.name,
      ),
    ).toEqual(["busy", "render", "db.query"])
  })
})
