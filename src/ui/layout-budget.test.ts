import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"

import * as LayoutBudget from "./layout-budget.ts"

describe("the layout budget", () => {
  test("at 160 columns the details take 36% beside the data, and a tall body pads both frames", () => {
    const wide = LayoutBudget.split({ columns: 160, rows: 35 }, "row")

    expect([wide, LayoutBudget.tableRows(wide), LayoutBudget.detailsArea(wide)]).toEqual([
      { beside: true, roomy: true, main: { columns: 103, rows: 35 }, details: { columns: 57, rows: 35 } },
      29,
      { columns: 53, rows: 33 },
    ])
  })

  test("below 100 columns the details stack eight rows high, five for a heatmap cell, and the data drops its blank rows", () => {
    const rows = LayoutBudget.split({ columns: 80, rows: 19 }, "row")
    const cells = LayoutBudget.split({ columns: 80, rows: 19 }, "cell")

    expect([
      rows.main,
      rows.details,
      rows.roomy,
      LayoutBudget.tableRows(rows),
      cells.details,
      LayoutBudget.chartArea(cells),
    ]).toEqual([
      { columns: 80, rows: 11 },
      { columns: 80, rows: 8 },
      false,
      6,
      { columns: 80, rows: 5 },
      { columns: 78, rows: 11 },
    ])
  })

  test("a short body shrinks the stacked details first, to one line inside its border while the body holds it", () => {
    expect([
      LayoutBudget.split({ columns: 80, rows: 13 }, "row").details.rows,
      LayoutBudget.split({ columns: 80, rows: 7 }, "row").details.rows,
      LayoutBudget.split({ columns: 80, rows: 2 }, "row").details.rows,
    ]).toEqual([5, 3, 2])
  })

  test("the details are 34 to 60 columns wide, and a short wide body stays tight", () => {
    expect([
      LayoutBudget.split({ columns: 100, rows: 30 }, "row").details.columns,
      LayoutBudget.split({ columns: 200, rows: 30 }, "row").details.columns,
      LayoutBudget.split({ columns: 120, rows: 15 }, "row").roomy,
    ]).toEqual([36, 60, false])
  })

  test("the Flame gives its graph about two thirds of the body, and a short body keeps graph rows before details", () => {
    expect(
      Array.map([34, 18, 8, 5, 2], (rows: number) => {
        const layout = LayoutBudget.split({ columns: 80, rows }, "flame")

        return [layout.main.rows, layout.details.rows]
      }),
    ).toEqual([
      [22, 12],
      [12, 6],
      [5, 3],
      [4, 1],
      [2, 0],
    ])
  })

  test("Clients stacks its details five rows high, and puts them beside the list when that leaves under four list rows", () => {
    expect([
      LayoutBudget.split({ columns: 80, rows: 19 }, "clients"),
      LayoutBudget.split({ columns: 80, rows: 9 }, "clients").beside,
      LayoutBudget.split({ columns: 80, rows: 8 }, "clients"),
      LayoutBudget.split({ columns: 120, rows: 30 }, "clients").details,
    ]).toEqual([
      { beside: false, roomy: false, main: { columns: 80, rows: 14 }, details: { columns: 80, rows: 5 } },
      false,
      { beside: true, roomy: false, main: { columns: 46, rows: 8 }, details: { columns: 34, rows: 8 } },
      { columns: 43, rows: 30 },
    ])
  })
})

describe("the Metrics Charts budget", () => {
  test("from 100 columns the list takes 44% beside the details, 48 to 70 columns, and a tall body pads both", () => {
    expect([
      LayoutBudget.chartsSplit({ columns: 160, rows: 35 }),
      LayoutBudget.chartsSplit({ columns: 120, rows: 30 }),
      LayoutBudget.chartsSplit({ columns: 100, rows: 12 }),
    ]).toEqual([
      LayoutBudget.ChartsSplit.Beside({
        roomy: true,
        list: { columns: 70, rows: 35 },
        details: { columns: 90, rows: 35 },
      }),
      LayoutBudget.ChartsSplit.Beside({
        roomy: true,
        list: { columns: 52, rows: 30 },
        details: { columns: 68, rows: 30 },
      }),
      LayoutBudget.ChartsSplit.Beside({
        roomy: false,
        list: { columns: 48, rows: 12 },
        details: { columns: 52, rows: 12 },
      }),
    ])
  })

  test("below 100 columns the list sits above a details region split in two halves, and keeps at least 3 rows", () => {
    expect([
      LayoutBudget.chartsSplit({ columns: 80, rows: 19 }),
      LayoutBudget.chartsSplit({ columns: 81, rows: 8 }),
    ]).toEqual([
      LayoutBudget.ChartsSplit.Stacked({
        list: { columns: 80, rows: 5 },
        distribution: { columns: 40, rows: 14 },
        history: { columns: 40, rows: 14 },
      }),
      LayoutBudget.ChartsSplit.Stacked({
        list: { columns: 81, rows: 3 },
        distribution: { columns: 40, rows: 5 },
        history: { columns: 41, rows: 5 },
      }),
    ])
  })
})
