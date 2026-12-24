import { describe, expect, test } from "bun:test"
import * as Option from "effect/Option"

import { overflowHint } from "./overflow.ts"

describe("overflowHint", () => {
  test("says which rows show, how many hide above and below, and which is selected, numbered from 1", () => {
    expect([
      overflowHint({ first: 0, shown: 24, total: 24, selected: Option.some(0) }),
      overflowHint({ first: 0, shown: 28, total: 59, selected: Option.some(10) }),
      overflowHint({ first: 8, shown: 5, total: 59, selected: Option.some(10) }),
      overflowHint({ first: 54, shown: 5, total: 59, selected: Option.none() }),
    ]).toEqual([
      "rows 1–24 of 24 · selected 1",
      "rows 1–28 of 59 · ↓ 31 below · selected 11",
      "rows 9–13 of 59 · ↑ 8 above · ↓ 46 below · selected 11",
      "rows 55–59 of 59 · ↑ 54 above",
    ])
  })

  test("a list with no room says how many rows it holds, and an empty list says nothing", () => {
    expect([
      overflowHint({ first: 0, shown: 0, total: 1, selected: Option.some(0) }),
      overflowHint({ first: 0, shown: 0, total: 0, selected: Option.none() }),
    ]).toEqual(["1 row · none fit · selected 1", ""])
  })
})
