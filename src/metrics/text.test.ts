import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Function from "effect/Function"

import * as MetricsText from "./text.ts"

describe("spanText", () => {
  test("reads tenths below ten seconds, whole seconds below a minute, then minutes and hours", () => {
    expect(
      Array.map(
        [
          Duration.millis(500),
          Duration.millis(16_540),
          Duration.seconds(41.4),
          Duration.seconds(125),
          Duration.minutes(64),
        ],
        MetricsText.spanText,
      ),
    ).toEqual(["0.5s", "17s", "41s", "2m 5s", "1h 4m"])
  })
})

describe("wrapSegments", () => {
  test("joins segments with · while they fit, starts a line for the next, and breaks a wider one between words", () => {
    expect([
      MetricsText.wrapSegments(["p50 (25, 50] ms", "p95 (100, 250] ms", "p99 > 250 ms"], 34),
      MetricsText.wrapSegments(["a segment wider than the line", "b"], 10),
    ]).toEqual([
      ["p50 (25, 50] ms", "p95 (100, 250] ms · p99 > 250 ms"],
      ["a segment", "wider than", "the line", "b"],
    ])
  })
})

describe("fittingByPriority", () => {
  test("drops the least important segments first and keeps the rest in their order", () => {
    const segments = [
      { text: "Polling", priority: 0 },
      { text: "checkout-api", priority: 4 },
      { text: "13 series", priority: 3 },
      { text: "every 500ms", priority: 2 },
    ]

    expect(
      Array.map([80, 34], (columns) =>
        Function.pipe(
          segments,
          MetricsText.fittingByPriority(columns),
          Array.map((kept) => kept.text),
        ),
      ),
    ).toEqual([
      ["Polling", "checkout-api", "13 series", "every 500ms"],
      ["Polling", "13 series", "every 500ms"],
    ])
  })
})
