import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"

import * as DurationBuckets from "./DurationBuckets.ts"
import * as SpanText from "./span-text.ts"

describe("span-text.shortDuration", () => {
  test("durations keep three significant digits in at most six characters", () => {
    expect(
      Array.map(
        [999, 999.6, 1234, 12_340, 123_400, 999_400, 999_600, 2_000_000_000, 4_000_000_000_000],
        SpanText.shortDuration,
      ),
    ).toEqual(["999ns", "1.00µs", "1.23µs", "12.3µs", "123µs", "999µs", "1.00ms", "2.00s", "4000s"])
  })

  test("a negative duration keeps its sign and one no number holds reads —", () => {
    expect(Array.map([-4_999_999_999, -1234, Number.NaN, Infinity, -Infinity], SpanText.shortDuration)).toEqual([
      "-5.00s",
      "-1.23µs",
      "—",
      "—",
      "—",
    ])
  })
})

describe("span-text.shortUpperBound and span-text.shortLowerBound", () => {
  test("an upper bound rounds up to the next shown value, across unit boundaries", () => {
    expect(
      Array.map(
        [999, 999.9, 1000, 1001, 999_400, 999_999, 1_000_000, 1_000_001, 3_162_277, 999_500_000_000, -3_162_277],
        SpanText.shortUpperBound,
      ),
    ).toEqual([
      "999ns",
      "999ns",
      "1.00µs",
      "1.01µs",
      "1.00ms",
      "1.00ms",
      "1.00ms",
      "1.01ms",
      "3.17ms",
      "1000s",
      "-3.16ms",
    ])
  })

  test("a lower bound rounds down to the shown value below it", () => {
    expect(Array.map([1999, 316_228, 19_952_623, 944_060_876_286, 1_000_000], SpanText.shortLowerBound)).toEqual([
      "1.99µs",
      "316µs",
      "19.9ms",
      "944s",
      "1.00ms",
    ])
  })
})

const unitSizes = [
  ["ns", 1],
  ["µs", 1000],
  ["ms", 1_000_000],
  ["s", 1_000_000_000],
] as const

const shownNanos = (text: string) =>
  Function.pipe(
    unitSizes,
    Array.findFirst(([unit]) => text.endsWith(unit)),
    Option.match({
      onNone: () => Number.NaN,
      onSome: ([unit, size]) => Number(text.slice("≤".length, -unit.length)) * size,
    }),
  )

const estimatesOf = (durations: ReadonlyArray<number>, quantiles: ReadonlyArray<number>) => {
  const histogram = DurationBuckets.ReducerSum.combineAll(
    Array.map(durations, (nanos) => DurationBuckets.single(DurationBuckets.bucketOf(nanos))),
  )

  return Array.map(quantiles, (q) =>
    DurationBuckets.quantile({ histogram, fraction: q, max: Array.reduce(durations, -Infinity, Math.max) }).pipe(
      Option.getOrThrow,
      SpanText.estimateText,
    ),
  )
}

describe("span-text.estimateText", () => {
  test("120 spans of 3,162,277 ns read ≤3.17ms at p50, p95 and p99, at or above every one of them", () => {
    const shown = estimatesOf(Array.replicate(3_162_277, 120), [0.5, 0.95, 0.99])

    expect([shown, Array.every(shown, (text) => shownNanos(text) >= 3_162_277)]).toEqual([
      ["≤3.17ms", "≤3.17ms", "≤3.17ms"],
      true,
    ])
  })

  test("a bound clamped to the longest span just past a unit boundary reads the next shown value up", () => {
    expect(
      Array.map([999_999, 1_000_001, 999_999_999], (nanos) =>
        Array.getUnsafe(estimatesOf(Array.replicate(nanos, 120), [0.5]), 0),
      ),
    ).toEqual(["≤1.00ms", "≤1.01ms", "≤1.00s"])
  })

  test("over 120 known durations every shown bound is at or above the true nearest-rank value and less than 7% above it", () => {
    const durations = Array.makeBy(120, (index) => Math.round(900 * 1.1 ** index))
    const quantiles = [0.5, 0.9, 0.95, 0.99]

    const checked = Array.zipWith(estimatesOf(durations, quantiles), quantiles, (text, q) => {
      const truth = Array.getUnsafe(durations, Math.ceil(q * durations.length) - 1)

      return shownNanos(text) >= truth && shownNanos(text) < 1.07 * truth
    })

    expect(checked).toEqual([true, true, true, true])
  })
})
