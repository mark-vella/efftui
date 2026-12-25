import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"

import { rowText } from "@efftui/metrics/Run.ts"

import { barChart } from "./BarChart.ts"

describe("barChart", () => {
  test("bars grow in eighths of a cell relative to the largest value, with the value right-aligned", () => {
    const rows = barChart(
      [
        { label: "200", value: 39, valueText: "39" },
        { label: "404", value: 1, valueText: "1" },
        { label: "500", value: 0, valueText: "0" },
      ],
      20,
      "cut",
    )

    expect(Array.map(rows, rowText)).toEqual([
      "200 █████████████ 39", //
      "404 ▍              1",
      "500                0",
    ])
  })

  test("a long label is cut to a third of the width, and its bar is drawn in the bar ink", () => {
    const [row] = barChart([{ label: "a very long label", value: 2, valueText: "2" }], 15, "cut")

    expect(row).toEqual([
      { text: "a ve… ", ink: "text" },
      { text: "███████", ink: "bar" },
      { text: " ", ink: "muted" },
      { text: "2", ink: "text" },
    ])
  })

  test("a label cut at an emoji drops the emoji whole when it would overflow, and the bar stays in its column", () => {
    expect(
      Array.map(
        barChart(
          [
            { label: "abc😀 long label", value: 2, valueText: "2" },
            { label: "ab😀 long label", value: 2, valueText: "2" },
          ],
          15,
          "cut",
        ),
        rowText,
      ),
    ).toEqual(["abc…  ███████ 2", "ab😀… ███████ 2"])
  })

  test("a long value text is cut to a third of the width", () => {
    expect(Array.map(barChart([{ label: "p99", value: 1, valueText: "123456789012345" }], 15, "cut"), rowText)).toEqual(
      ["p99 █████ 1234…"],
    )
  })

  test("a label from the app shows its control characters as spaces", () => {
    expect(Array.map(barChart([{ label: "a\u001b[2Jb", value: 1, valueText: "1" }], 30, "cut"), rowText)).toEqual([
      "a [2Jb █████████████████████ 1",
    ])
  })
})
