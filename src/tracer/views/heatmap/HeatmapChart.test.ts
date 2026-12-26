import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Option from "effect/Option"

import * as DurationBuckets from "@efftui/tracer/DurationBuckets.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { ingestReported, someParent, span, spanJson, succeededBetween } from "@efftui/tracer/fixtures.ts"

import * as HeatmapChart from "./HeatmapChart.ts"
import type { Segment } from "./HeatmapChart.ts"
import * as LatencyGrid from "./LatencyGrid.ts"

const ms = (millis: number) => `${millis * 1_000_000}`

const requestParent = someParent(spanJson({ spanId: "request", name: "request" }))

const ended = LatencyGrid.endedSpans(
  Array.reduce(
    [
      span({ spanId: "request", name: "db.query", status: succeededBetween(ms(0), ms(10)) }),
      span({ spanId: "hit-1", name: "cache.hit", status: succeededBetween(ms(0), ms(1)), parent: requestParent }),
      span({ spanId: "hit-2", name: "cache.hit", status: succeededBetween(ms(1), ms(2)), parent: requestParent }),
      span({ spanId: "hit-3", name: "cache.hit", status: succeededBetween(ms(9), ms(10)) }),
    ],
    SpanTree.empty,
    ingestReported,
  ),
)

const gridOf = (columns: number, rows: number) =>
  Option.getOrThrow(LatencyGrid.grid(ended, { columns, rows }, LatencyGrid.allNames))

const drawn = (row: ReadonlyArray<Segment>) =>
  Array.join(
    Array.map(row, ({ text, bg }) => (bg === "accent" ? `[${text}]` : text)),
    "",
  )

const chartOf = (fastest: number) => {
  const spread = LatencyGrid.endedSpans(
    Array.reduce(
      [
        span({ spanId: "fast", name: "fast", status: succeededBetween("0", `${fastest}`) }),
        span({ spanId: "slow", name: "slow", status: succeededBetween("0", "1000000000") }),
      ],
      SpanTree.empty,
      ingestReported,
    ),
  )

  const grid = Option.getOrThrow(LatencyGrid.grid(spread, { columns: 5, rows: 17 }, LatencyGrid.allNames))

  return Array.map(HeatmapChart.chartRows(grid, grid.busiest, 17), drawn)
}

describe("the heatmap chart", () => {
  test("a cell's glyph darkens with the log of its count against the busiest cell's, so one or two spans still show", () => {
    expect(Array.map([0, 1, 2, 6, 7, 21, 22, 61], (count) => HeatmapChart.densityGlyph(count, 61))).toEqual([
      " ",
      "░",
      "▒",
      "▒",
      "▓",
      "▓",
      "█",
      "█",
    ])
  })

  test("draws the slowest band first, each with its longest duration, and the cursor cell solid in the accent", () => {
    const rows = HeatmapChart.chartRows(gridOf(5, 3), { column: 0, band: 0 }, 3)

    expect(Array.map(rows, drawn)).toEqual(["10.0ms┤    ▓", "3.17ms┤     ", "1.00ms┤[ ]   ▓", "      └    ▏"])
    expect(Array.map(rows[2] ?? [], (segment) => [segment.fg, segment.bg])).toEqual([
      ["accent", "row"],
      ["axis", "row"],
      ["row", "accent"],
      ["density", "row"],
    ])
  })

  test("every band is as many rows high as every other, with whole empty bands and then blank rows above to fill", () => {
    const hits = LatencyGrid.endedSpans(
      Array.reduce(
        [
          span({ spanId: "hit-1", name: "cache.hit", status: succeededBetween(ms(0), ms(1)) }),
          span({ spanId: "hit-2", name: "cache.hit", status: succeededBetween(ms(9), ms(10)) }),
        ],
        SpanTree.empty,
        ingestReported,
      ),
    )

    const chartWithRows = (rows: number) => {
      const grid = Option.getOrThrow(LatencyGrid.grid(hits, { columns: 5, rows }, LatencyGrid.allNames))

      return Array.map(HeatmapChart.chartRows(grid, grid.busiest, rows), drawn)
    }

    expect([chartWithRows(7), chartWithRows(8)]).toEqual([
      [
        "      │",
        "1.06ms┤     ",
        "      │     ",
        "1.00ms┤█   [ ]",
        "      │█   [ ]",
        " 945µs┤     ",
        "      │     ",
        "      └    ▏",
      ],
      [
        "1.06ms┤     ",
        "      │     ",
        "1.00ms┤█   [ ]",
        "      │█   [ ]",
        " 945µs┤     ",
        "      │     ",
        " 892µs┤     ",
        "      │     ",
        "      └    ▏",
      ],
    ])
  })

  test("in an 80x24 chart the bands keep two rows each, an empty band goes below only where it fits, then blank rows", () => {
    expect([chartOf(300_000), chartOf(320_000)]).toEqual([
      [
        "      │",
        " 1.00s┤    [ ]",
        "      │    [ ]",
        " 317ms┤     ",
        "      │     ",
        " 100ms┤     ",
        "      │     ",
        "31.7ms┤     ",
        "      │     ",
        "10.0ms┤     ",
        "      │     ",
        "3.17ms┤     ",
        "      │     ",
        "1.00ms┤     ",
        "      │     ",
        " 317µs┤█    ",
        "      │█    ",
        "      └    ▏",
      ],
      [
        "      │",
        " 1.00s┤    [ ]",
        "      │    [ ]",
        " 317ms┤     ",
        "      │     ",
        " 100ms┤     ",
        "      │     ",
        "31.7ms┤     ",
        "      │     ",
        "10.0ms┤     ",
        "      │     ",
        "3.17ms┤     ",
        "      │     ",
        "1.00ms┤█    ",
        "      │█    ",
        " 317µs┤     ",
        "      │     ",
        "      └    ▏",
      ],
    ])
  })

  test("the time axis marks round offsets before the newest span, which ends in the last column", () => {
    const rows = HeatmapChart.chartRows(gridOf(40, 3), { column: 0, band: 0 }, 3)

    expect(Option.map(Array.last(rows), drawn)).toEqual(Option.some("      └       ▏-8ms   ▏-6ms   ▏-4ms   ▏-2ms   ▏"))
  })

  test("the footer shows the cell's durations, time range and count, then its most frequent names that fit", () => {
    const band = Array.headNonEmpty(gridOf(5, 3).bands)

    const summary: LatencyGrid.CellSummary = {
      band,
      nanosBeforeNewest: { from: 15_000_000n, to: 10_000_000n },
      endedBetween: { from: 1_775_000_000_000_000_000n, to: 1_775_000_000_005_000_000n },
      count: 7,
      names: [
        { name: "cache.hit", count: 4 },
        { name: "db.query", count: 1 },
        { name: "render", count: 1 },
        { name: "validate", count: 1 },
      ],
    }

    expect([
      HeatmapChart.footerLines(summary, 80),
      HeatmapChart.footerLines(summary, 32)[1],
      HeatmapChart.footerLines(summary, 31)[1],
      HeatmapChart.footerLines(summary, 10)[1],
      HeatmapChart.copiedText(summary),
    ]).toEqual([
      [
        "> 316µs and ≤ 1.00ms  ended 15.0ms to 10.0ms before the newest span  7 spans",
        "cache.hit 4  db.query 1  render 1  +1 more",
      ],
      "cache.hit 4  db.query 1  +2 more",
      "cache.hit 4  +3 more",
      "+4 more",
      "> 316µs and ≤ 1.00ms, ended 2026-03-31T23:33:20.000Z to 2026-03-31T23:33:20.005Z, 7 spans: cache.hit 4, db.query 1, render 1, +1 more",
    ])
  })

  test("the footer fits names by the terminal cells they take, so wide names are dropped whole", () => {
    const summary: LatencyGrid.CellSummary = {
      band: Array.headNonEmpty(gridOf(5, 3).bands),
      nanosBeforeNewest: { from: 15_000_000n, to: 10_000_000n },
      endedBetween: { from: 1_775_000_000_000_000_000n, to: 1_775_000_000_005_000_000n },
      count: 5,
      names: [
        { name: "数据库查询", count: 3 },
        { name: "缓存读取", count: 2 },
      ],
    }

    expect(Array.map([24, 21, 20], (width) => HeatmapChart.footerLines(summary, width)[1])).toEqual([
      "数据库查询 3  缓存读取 2",
      "数据库查询 3  +1 more",
      "+2 more",
    ])
  })

  test("an empty cell copies its durations, its time range and no names", () => {
    const band = Array.headNonEmpty(gridOf(5, 3).bands)

    expect(
      HeatmapChart.copiedText({
        band,
        nanosBeforeNewest: { from: 5_000_000n, to: 0n },
        endedBetween: { from: 1_775_000_000_000_000_000n, to: 1_775_000_000_005_000_000n },
        count: 0,
        names: [],
      }),
    ).toBe("> 316µs and ≤ 1.00ms, ended 2026-03-31T23:33:20.000Z to 2026-03-31T23:33:20.005Z, 0 spans")
  })

  test("a cell that ended past the last date copies its time before the newest span instead", () => {
    const band = Array.headNonEmpty(gridOf(5, 3).bands)

    expect(
      HeatmapChart.copiedText({
        band,
        nanosBeforeNewest: { from: 10n, to: 0n },
        endedBetween: { from: 10n ** 25n, to: 10n ** 25n + 1n },
        count: 1,
        names: [{ name: "far.future", count: 1 }],
      }),
    ).toBe("> 316µs and ≤ 1.00ms, ended 10ns to 0ns before the newest span, 1 span: far.future 1")
  })

  test("the scope names the filter and counts the ended spans it passes out of all of them", () => {
    const grid = gridOf(5, 3)
    const reserve = LatencyGrid.NameFilter.cases.OneName.make({ name: "inventory.reserve" })

    expect([
      HeatmapChart.scopeText(LatencyGrid.allNames, Option.none()),
      HeatmapChart.scopeText(LatencyGrid.allNames, Option.some({ ...grid, counted: 7, total: 7 })),
      HeatmapChart.scopeText(reserve, Option.some({ ...grid, counted: 2, total: 7 })),
    ]).toEqual(["all spans", "all spans · 7 ended spans", "only inventory.reserve · 2 of 7 ended spans"])
  })

  test("a band excludes its lower bound and includes its upper one; the fastest has no lower, the slowest no upper", () => {
    expect([
      HeatmapChart.bandRange({ first: 0, last: 0 }),
      HeatmapChart.bandRange({ first: 241, last: 280 }),
      HeatmapChart.bandRange({ first: 441, last: DurationBuckets.lastBucket }),
      HeatmapChart.bandRange({ first: 0, last: DurationBuckets.lastBucket }),
      HeatmapChart.bandLabel({ first: DurationBuckets.lastBucket, last: DurationBuckets.lastBucket }),
    ]).toEqual(["≤ 1ns", "> 1.00ms and ≤ 10.0ms", "> 100s", "any duration", "∞"])
  })
})
