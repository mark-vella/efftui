import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"

import * as Bars from "./bars.ts"
import { cells } from "./bars.ts"

const at = (cell: number, eighths: number): Bars.CellOffset => ({ cell, eighths })

const gap = (count: number): Bars.BarRun => ({ text: " ".repeat(count), fg: "row", bg: "row" })

const fill = (count: number): Bars.BarRun => ({ text: "█".repeat(count), fg: "bar", bg: "bar" })

describe("bars.paint", () => {
  test("a partial leading cell is drawn in row ink on bar ink, a partial trailing cell in bar ink on row ink", () => {
    expect(Bars.paint({ start: at(1, 4), end: at(5, 2) }, cells(10))).toEqual([
      gap(1),
      { text: "▌", fg: "row", bg: "bar" },
      fill(3),
      { text: "▎", fg: "bar", bg: "row" },
      gap(4),
    ])
  })

  test("a bar across the whole width is a single fill", () => {
    expect(Bars.paint({ start: at(0, 0), end: at(10, 0) }, cells(10))).toEqual([fill(10)])
  })

  test("a bar inside one cell grows to the nearer edge of that cell", () => {
    expect(Bars.paint({ start: at(3, 1), end: at(3, 3) }, cells(10))).toEqual([
      gap(3),
      { text: "▍", fg: "bar", bg: "row" },
      gap(6),
    ])
    expect(Bars.paint({ start: at(3, 5), end: at(3, 7) }, cells(10))).toEqual([
      gap(3),
      { text: "▋", fg: "row", bg: "bar" },
      gap(6),
    ])
  })
})

describe("bars.cells", () => {
  test("a layout measurement rounds down to whole cells up to 10,000, and a negative or non-finite one is zero", () => {
    expect(
      Array.map([10.7, 3, -2, Number.NaN, Number.POSITIVE_INFINITY, 1e9, 2 ** 53, Number.MAX_VALUE], (count): number =>
        cells(count),
      ),
    ).toEqual([10, 3, 0, 0, 0, 10_000, 10_000, 10_000])
  })
})
