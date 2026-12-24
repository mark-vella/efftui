import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"

import { rowText } from "@efftui/metrics/Run.ts"

import { lineChart } from "./LineChart.ts"

const asText = () => (value: number) => `${value}`

const chartText = (values: ReadonlyArray<number>, columns: number, rows: number) =>
  Array.map(lineChart([{ values, ink: "line" }], { columns, rows }, asText).rows, rowText)

describe("lineChart", () => {
  test("a rising line steps up one row per value, with a label on each row it fits", () => {
    expect(chartText([0, 1, 2, 3], 10, 4)).toEqual([
      "3┤       ╭", //
      "2┤      ╭╯",
      "1┤     ╭╯ ",
      "0┤     ╯  ",
    ])
  })

  test("a line that falls and rises draws its corners and the rows it crosses", () => {
    expect(chartText([0, 6, 0, 3], 8, 4)).toEqual([
      "6┤   ╭╮ ", //
      "4┤   ││╭",
      "2┤   │││",
      "0┤   ╯╰╯",
    ])
  })

  test("the axis rises to the next round value and labels the rows of round values only", () => {
    expect(chartText([0, 89.14, 40, 60], 10, 13)).toEqual([
      "100┤      ", //
      "   │   ╭╮ ",
      "   │   ││ ",
      "   │   ││ ",
      "   │   ││ ",
      "   │   ││╭",
      " 50┤   │││",
      "   │   │╰╯",
      "   │   │  ",
      "   │   │  ",
      "   │   │  ",
      "   │   │  ",
      "  0┤   ╯  ",
    ])
  })

  test("a value on a round step is drawn on the row its label names", () => {
    expect(chartText([1, 2, 1, 2], 8, 7)).toEqual([
      "  2┤ ╭╮╭", //
      "1.5┤ │││",
      "   │ │││",
      "  1┤ ╯╰╯",
      "0.5┤    ",
      "   │    ",
      "  0┤    ",
    ])
  })

  test("a flat line runs along the top, as the axis starts at zero", () => {
    expect(chartText([5, 5, 5], 10, 3)).toEqual([
      "5┤      ──", //
      " │        ",
      "0┤        ",
    ])
  })

  test("a single sample is one dash in the newest column", () => {
    expect(chartText([4], 6, 3)).toEqual([
      "4┤   ─", //
      "2┤    ",
      "0┤    ",
    ])
  })

  test("all zeros lie on the bottom row, labelled once", () => {
    expect(chartText([0, 0, 0], 6, 3)).toEqual([
      " │    ", //
      " │    ",
      "0┤  ──",
    ])
  })

  test("only the newest values that fit are drawn, and the axis spans just those", () => {
    expect(chartText([100, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 6, 3)).toEqual([
      "10┤╭──", //
      " 5┤╯  ",
      " 0┤   ",
    ])
  })

  test("each line counts the newest values drawn, at most one more than the plot's columns", () => {
    const plot = lineChart(
      [
        { values: [100, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], ink: "line" },
        { values: [3, 4], ink: "secondLine" },
      ],
      { columns: 6, rows: 3 },
      asText,
    )

    expect([plot.labelColumns, plot.plotColumns, plot.drawnPerLine]).toEqual([2, 3, [4, 2]])
  })

  test("each line keeps its own ink, and the later line wins where they cross", () => {
    const { rows } = lineChart(
      [
        { values: [1, 1], ink: "line" },
        { values: [0, 2], ink: "secondLine" },
      ],
      { columns: 4, rows: 3 },
      asText,
    )

    expect(rows).toEqual([
      [
        { text: "2", ink: "muted" },
        { text: "┤", ink: "muted" },
        { text: " ", ink: "muted" },
        { text: "╭", ink: "secondLine" },
      ],
      [
        { text: "1", ink: "muted" },
        { text: "┤", ink: "muted" },
        { text: " ", ink: "muted" },
        { text: "│", ink: "secondLine" },
      ],
      [
        { text: "0", ink: "muted" },
        { text: "┤", ink: "muted" },
        { text: " ", ink: "muted" },
        { text: "╯", ink: "secondLine" },
      ],
    ])
  })

  test("a range too wide for a round step is labelled at its bounds", () => {
    expect(chartText([1, 1.7e308], 14, 3)).toEqual([
      "1.7e+308┤    ╭", //
      "        │    │",
      "       0┤    ╯",
    ])
  })

  test("a chart under two rows, or with no values, has no rows", () => {
    expect([chartText([1, 2], 10, 1), chartText([], 10, 4)]).toEqual([[], []])
  })
})
