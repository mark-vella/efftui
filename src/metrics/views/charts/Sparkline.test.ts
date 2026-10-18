import { describe, expect, test } from "bun:test"

import { sparkline } from "./Sparkline.ts"

describe("sparkline", () => {
  test("a rising series climbs from ▁ to █, newest at the right", () => {
    expect(sparkline([0, 1, 2, 3, 4, 5, 6, 7], 8)).toBe("▁▂▃▄▅▆▇█")
  })

  test("only the newest values that fit are drawn, scaled from the lowest to the highest of them", () => {
    expect(sparkline([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 8)).toBe("▁▂▃▄▅▆▇█")
  })

  test("a series that moves a little above a large value fills the height", () => {
    expect(sparkline([200, 204, 202, 206], 4)).toBe("▁▆▃█")
  })

  test("cells left of the oldest value stay blank", () => {
    expect([sparkline([3], 8), sparkline([], 4)]).toEqual(["       ▄", "    "])
  })

  test("a flat series runs at the middle level, whatever its value", () => {
    expect([sparkline([5, 5, 5], 5), sparkline([0, 0, 0], 5)]).toEqual(["  ▄▄▄", "  ▄▄▄"])
  })

  test("a series spanning the widest finite range keeps its shape", () => {
    expect(sparkline([-1.7e308, 0, 1.7e308], 3)).toBe("▁▅█")
  })

  test("a negative value is drawn from the lowest value up", () => {
    expect(sparkline([-2, 2], 2)).toBe("▁█")
  })
})
