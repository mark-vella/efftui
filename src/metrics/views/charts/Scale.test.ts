import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"

import * as Scale from "./Scale.ts"

describe("roundAxis", () => {
  test("a range widens to the next round value, with ticks on round steps", () => {
    expect(Scale.roundAxis({ low: 0, high: 89.14 }, 12)).toEqual({ range: { low: 0, high: 100 }, ticks: [0, 50, 100] })
  })

  test("a tall axis gets a tick every few rows", () => {
    expect(Scale.roundAxis({ low: 0, high: 92 }, 18)).toEqual({
      range: { low: 0, high: 100 },
      ticks: [0, 20, 40, 60, 80, 100],
    })
  })

  test("a short axis gets at most one tick per row", () => {
    expect([Scale.roundAxis({ low: 0, high: 3 }, 3), Scale.roundAxis({ low: 0, high: 3 }, 2)]).toEqual([
      { range: { low: 0, high: 3 }, ticks: [0, 1, 2, 3] },
      { range: { low: 0, high: 4 }, ticks: [0, 2, 4] },
    ])
  })

  test("a range below zero widens down to a round value too", () => {
    expect(Scale.roundAxis({ low: -3, high: 7 }, 4)).toEqual({ range: { low: -5, high: 10 }, ticks: [-5, 0, 5, 10] })
  })

  test("a range no round step fits in the rows keeps its own bounds as its ticks", () => {
    expect(Scale.roundAxis({ low: -3, high: 7 }, 1)).toEqual({ range: { low: -3, high: 7 }, ticks: [-3, 7] })
  })

  test("a range too wide to widen keeps its own bounds as its ticks", () => {
    expect([
      Scale.roundAxis({ low: 0, high: 1.7e308 }, 4),
      Scale.roundAxis({ low: -1.7e308, high: 1.7e308 }, 4),
    ]).toEqual([
      { range: { low: 0, high: 1.7e308 }, ticks: [0, 1.7e308] },
      { range: { low: -1.7e308, high: 1.7e308 }, ticks: [-1.7e308, 1.7e308] },
    ])
  })

  test("an empty range keeps its one value", () => {
    expect(Scale.roundAxis({ low: 0, high: 0 }, 5)).toEqual({ range: { low: 0, high: 0 }, ticks: [0] })
  })
})

describe("stepOf", () => {
  test("places a value within a range as wide as two finite numbers allow", () => {
    expect(
      Array.map([-1.7e308, 0, 1.7e308], (value) =>
        Scale.stepOf({ range: { low: -1.7e308, high: 1.7e308 }, value, steps: 4 }),
      ),
    ).toEqual([0, 2, 4])
  })
})

describe("extentOf", () => {
  test("spans the lowest to the highest value, and nothing spans zero to zero", () => {
    expect([Scale.extentOf([200, 204, 202]), Scale.extentOf([])]).toEqual([
      { low: 200, high: 204 },
      { low: 0, high: 0 },
    ])
  })
})
