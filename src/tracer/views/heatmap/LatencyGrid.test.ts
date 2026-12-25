import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as BigInt from "effect/BigInt"
import * as Option from "effect/Option"

import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { ingestReported, someParent, span, spanJson, startedAt, succeededBetween } from "@efftui/tracer/fixtures.ts"

import { bandLabel, bandRange } from "./HeatmapChart.ts"
import * as LatencyGrid from "./LatencyGrid.ts"
import type { Grid } from "./LatencyGrid.ts"

const ms = (millis: number) => `${millis * 1_000_000}`

const treeOf = (spans: ReadonlyArray<SpanTree.Telemetry>) => Array.reduce(spans, SpanTree.empty, ingestReported)

const requestParent = someParent(spanJson({ spanId: "request", name: "request" }))

const spans = treeOf([
  span({ spanId: "request", name: "db.query", status: succeededBetween(ms(0), ms(10)) }),
  span({ spanId: "hit-1", name: "cache.hit", status: succeededBetween(ms(0), ms(1)), parent: requestParent }),
  span({ spanId: "hit-2", name: "cache.hit", status: succeededBetween(ms(1), ms(2)), parent: requestParent }),
  span({ spanId: "hit-3", name: "cache.hit", status: succeededBetween(ms(9), ms(10)) }),
  span({ spanId: "render", name: "render", status: startedAt(ms(3)) }),
])

const countsOf = (grid: Grid) =>
  Array.map(grid.bands, (_, band) =>
    Array.makeBy(grid.time.columns, (column) => LatencyGrid.countAt(grid, { column, band })),
  )

const gridOf = (tree: SpanTree.SpanTree, columns: number, rows: number, filter = LatencyGrid.allNames) =>
  LatencyGrid.grid(LatencyGrid.endedSpans(tree), { columns, rows }, filter)

describe("the latency grid", () => {
  test("counts each ended span by when it ended and how long it took, fastest band first, leaving out running spans", () => {
    const grid = Option.getOrThrow(gridOf(spans, 5, 3))

    expect([grid.time.step, grid.time.end, grid.time.newest]).toEqual([2_500_000n, 12_500_000n, 10_000_000n])
    expect(Array.map(grid.bands, bandRange)).toEqual([
      "> 316µs and ≤ 1.00ms",
      "> 1.00ms and ≤ 3.17ms",
      "> 3.16ms and ≤ 10.0ms",
    ])
    expect(countsOf(grid)).toEqual([
      [2, 0, 0, 0, 1],
      [0, 0, 0, 0, 0],
      [0, 0, 0, 0, 1],
    ])
    expect([grid.busiest, grid.mostSpans]).toEqual([{ column: 0, band: 0 }, 2])
  })

  test("a filtered grid counts the ended spans its name passes and keeps the count of all of them", () => {
    const only = LatencyGrid.NameFilter.cases.OneName.make({ name: "cache.hit" })

    expect(
      Array.map([gridOf(spans, 5, 3), gridOf(spans, 5, 3, only)], (grid) =>
        Option.map(grid, ({ counted, total }) => [counted, total]),
      ),
    ).toEqual([Option.some([4, 4]), Option.some([3, 4])])
  })

  test("with more rows it splits the durations finer and fills the rows with empty bands below and above the spans", () => {
    const grid = Option.getOrThrow(gridOf(spans, 5, 20))

    expect([
      grid.bands.length,
      bandRange(Array.headNonEmpty(grid.bands)),
      bandRange(Array.lastNonEmpty(grid.bands)),
      Array.filter(
        Array.map(countsOf(grid), (row) =>
          Array.join(
            Array.map(row, (count) => `${count}`),
            ",",
          ),
        ),
        (row) => row !== "0,0,0,0,0",
      ),
    ]).toEqual([20, "> 251µs and ≤ 317µs", "> 19.9ms and ≤ 25.2ms", ["2,0,0,0,1", "0,0,0,0,1"]])
  })

  test("the columns cover about the time the spans ended over, in tidy steps", () => {
    const spread = treeOf(
      Array.map([2000, 9000, 20_000], (end) =>
        span({ spanId: `ended-${end}`, name: "request", status: succeededBetween(ms(end - 5), ms(end)) }),
      ),
    )

    const { time } = Option.getOrThrow(gridOf(spread, 82, 3))

    expect([time.step, time.end - BigInt.BigInt(time.columns) * time.step, time.end]).toEqual([
      250_000_000n,
      -250_000_000n,
      20_250_000_000n,
    ])
  })

  test("merges buckets into decades to fit two rows, and the time steps grow to fit two columns", () => {
    const grid = Option.getOrThrow(gridOf(spans, 2, 2))

    expect([grid.time.step, Array.map(grid.bands, bandRange), countsOf(grid)]).toEqual([
      6_000_000n,
      ["> 100µs and ≤ 1.00ms", "> 1.00ms and ≤ 10.0ms"],
      [
        [2, 1],
        [0, 1],
      ],
    ])
  })

  test("a name filter counts only that name's spans on the same axes", () => {
    const grid = Option.getOrThrow(gridOf(spans, 5, 3, LatencyGrid.NameFilter.cases.OneName.make({ name: "db.query" })))

    expect([Array.map(grid.bands, bandLabel), countsOf(grid), grid.busiest]).toEqual([
      ["1.00ms", "3.17ms", "10.0ms"],
      [
        [0, 0, 0, 0, 0],
        [0, 0, 0, 0, 0],
        [0, 0, 0, 0, 1],
      ],
      { column: 4, band: 2 },
    ])
  })

  test("n steps from all names through each name, the most frequent first, and back to all", () => {
    const ended = LatencyGrid.endedSpans(spans)

    const trail = Array.scan([1, 2, 3], LatencyGrid.allNames, (filter) => LatencyGrid.nextFilter(ended, filter))

    expect(
      Array.map(trail, (filter) =>
        LatencyGrid.NameFilter.match(filter, { AllNames: () => "all", OneName: ({ name }) => name }),
      ),
    ).toEqual(["all", "cache.hit", "db.query", "all"])
  })

  test("shift+n steps back from all names to the least frequent name, then up to the most frequent and all again", () => {
    const ended = LatencyGrid.endedSpans(spans)

    const trail = Array.scan([1, 2, 3], LatencyGrid.allNames, (filter) => LatencyGrid.previousFilter(ended, filter))

    expect(
      Array.map(trail, (filter) =>
        LatencyGrid.NameFilter.match(filter, { AllNames: () => "all", OneName: ({ name }) => name }),
      ),
    ).toEqual(["all", "db.query", "cache.hit", "all"])
  })

  test("a filter on a name no span has any more shows all names again", () => {
    const ended = LatencyGrid.endedSpans(spans)
    const gone = LatencyGrid.NameFilter.cases.OneName.make({ name: "gone" })
    const kept = LatencyGrid.NameFilter.cases.OneName.make({ name: "db.query" })

    expect([LatencyGrid.shownFilter(ended, gone), LatencyGrid.shownFilter(ended, kept)]).toEqual([
      LatencyGrid.allNames,
      kept,
    ])
  })

  test("a cell's summary names its durations, its time before the newest span and its spans by name", () => {
    const grid = Option.getOrThrow(gridOf(spans, 5, 3))

    expect(LatencyGrid.summary(grid, { column: 0, band: 0 })).toEqual({
      band: Array.headNonEmpty(grid.bands),
      nanosBeforeNewest: { from: 10_000_000n, to: 7_500_000n },
      endedBetween: { from: 0n, to: 2_500_000n },
      count: 2,
      names: [{ name: "cache.hit", count: 2 }],
    })
  })

  test("a cell outside the grid is summarised as the nearest cell on its edge", () => {
    const grid = Option.getOrThrow(gridOf(spans, 5, 3))

    expect(LatencyGrid.summary(grid, { column: 9, band: 9 })).toEqual(LatencyGrid.summary(grid, { column: 4, band: 2 }))
  })

  test("a grid holds a point while the point's time is on the time axis and its duration in a band", () => {
    const grid = Option.getOrThrow(gridOf(spans, 5, 3))
    const point = LatencyGrid.pointOfCell(grid, { column: 0, band: 0 })

    expect([
      LatencyGrid.holdsPoint(grid, point),
      LatencyGrid.holdsPoint(grid, { ...point, end: -1n }),
      LatencyGrid.holdsPoint(grid, { ...point, end: 12_500_000n }),
      LatencyGrid.holdsPoint(grid, { ...point, bucket: 0 }),
    ]).toEqual([true, false, false, false])
  })

  test("a point on a cell stays on that cell's spans when a later span makes the time steps longer", () => {
    const shorter = Option.getOrThrow(gridOf(spans, 5, 3))
    const point = LatencyGrid.pointOfCell(shorter, { column: 0, band: 0 })
    const late = span({ spanId: "late", name: "late", status: succeededBetween(ms(39), ms(40)) })
    const grid = Option.getOrThrow(gridOf(ingestReported(spans, late), 5, 3))
    const cell = LatencyGrid.cellOfPoint(grid, point)

    expect([grid.time.step, cell, LatencyGrid.summary(grid, cell).names]).toEqual([
      10_000_000n,
      { column: 0, band: 0 },
      [{ name: "cache.hit", count: 2 }],
    ])
  })

  test("a tree with no ended span has no grid", () => {
    const running = treeOf([span({ spanId: "render", name: "render", status: startedAt(ms(3)) })])

    expect([gridOf(SpanTree.empty, 5, 3), gridOf(running, 5, 3)]).toEqual([Option.none(), Option.none()])
  })
})
