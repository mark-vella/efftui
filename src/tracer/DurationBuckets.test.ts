import { expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Option from "effect/Option"

import * as DurationBuckets from "./DurationBuckets.ts"

const kindOf = DurationBuckets.QuantileEstimate.$match({
  AtMost: () => "AtMost",
  Longest: () => "Longest",
  Above: () => "Above",
})

const histogramFrom = (durations: ReadonlyArray<number>) =>
  DurationBuckets.ReducerSum.combineAll(
    Array.map(durations, (nanos) => DurationBuckets.single(DurationBuckets.bucketOf(nanos))),
  )

test("a power of ten closes its bucket, and the next nanosecond opens the one above", () => {
  expect([
    DurationBuckets.bucketOf(0),
    DurationBuckets.bucketOf(1),
    DurationBuckets.bucketOf(10),
    DurationBuckets.bucketOf(1_000_000),
    DurationBuckets.bucketOf(1_000_001),
  ]).toEqual([0, 0, 40, 240, 241])
})

test("forty buckets span each power of ten, so 2 ms sits in the bucket closed by 2.11 ms", () => {
  expect([DurationBuckets.bucketOf(2_000_000), Math.round(DurationBuckets.upperBound(253))]).toEqual([253, 2_113_489])
})

test("durations from 1,000 s up share the last bucket, which has no upper bound", () => {
  expect([
    DurationBuckets.bucketOf(1e12),
    DurationBuckets.bucketOf(1e15),
    DurationBuckets.lastBucket,
    DurationBuckets.upperBound(DurationBuckets.lastBucket),
  ]).toEqual([480, 480, 480, Infinity])
})

test("histograms sum by adding the counts of each bucket, in bucket order", () => {
  const sum = DurationBuckets.ReducerSum.combineAll([histogramFrom([2_000_000, 10]), histogramFrom([10, 1_000_000])])

  expect([...sum]).toEqual([
    { bucket: 40, count: 2 },
    { bucket: 240, count: 1 },
    { bucket: 253, count: 1 },
  ])
})

test("adding two histograms gives the same counts as summing them all at once, and adding none changes nothing", () => {
  const histogram = histogramFrom([2_000_000, 10, 2_000_000])

  expect([
    [...DurationBuckets.ReducerSum.combine(histogramFrom([2_000_000]), histogramFrom([10, 2_000_000]))],
    [...DurationBuckets.ReducerSum.combine(histogram, DurationBuckets.ReducerSum.initialValue)],
  ]).toEqual([
    [
      { bucket: 40, count: 1 },
      { bucket: 253, count: 2 },
    ],
    [...histogram],
  ])
})

test("a quantile is the upper bound of the bucket its nearest rank falls in, kept at or below the longest", () => {
  const histogram = histogramFrom([1_000_000, 2_000_000, 2_000_000, 9_000_000])

  expect([
    DurationBuckets.quantile({ histogram, fraction: 0.25, max: 9_000_000 }),
    Option.map(DurationBuckets.quantile({ histogram, fraction: 0.5, max: 9_000_000 }), (estimate) => ({
      ...estimate,
      nanos: Math.round(estimate.nanos),
    })),
    DurationBuckets.quantile({ histogram, fraction: 0.95, max: 9_000_000 }),
  ]).toEqual([
    Option.some(DurationBuckets.QuantileEstimate.AtMost({ nanos: 1_000_000 })),
    Option.some(DurationBuckets.QuantileEstimate.AtMost({ nanos: 2_113_489 })),
    Option.some(DurationBuckets.QuantileEstimate.Longest({ nanos: 9_000_000 })),
  ])
})

test("with fewer than 100 durations p99's rank is the last, so p99 is the longest duration itself", () => {
  const durations = Array.makeBy(99, (index) => (index + 1) * 1_000_000)

  expect([
    DurationBuckets.quantile({ histogram: histogramFrom(durations), fraction: 0.99, max: 99_000_000 }),
    Option.map(
      DurationBuckets.quantile({
        histogram: histogramFrom([...durations, 100_000_000]),
        fraction: 0.99,
        max: 100_000_000,
      }),
      kindOf,
    ),
  ]).toEqual([Option.some(DurationBuckets.QuantileEstimate.Longest({ nanos: 99_000_000 })), Option.some("AtMost")])
})

test("over 120 known durations every bound is at or above the true nearest-rank value and less than 6% above it", () => {
  const durations = Array.makeBy(120, (index) => Math.round(1_000_000 * 1.037 ** index))
  const histogram = histogramFrom(durations)
  const longest = Array.lastNonEmpty(durations)

  const checked = Array.map([0.5, 0.9, 0.95, 0.99], (q) => {
    const truth = Array.getUnsafe(durations, Math.ceil(q * durations.length) - 1)
    const bound = Option.getOrThrow(DurationBuckets.quantile({ histogram, fraction: q, max: longest }))

    return { q, tag: kindOf(bound), holds: bound.nanos >= truth && bound.nanos / DurationBuckets.boundRatio < truth }
  })

  expect(checked).toEqual([
    { q: 0.5, tag: "AtMost", holds: true },
    { q: 0.9, tag: "AtMost", holds: true },
    { q: 0.95, tag: "AtMost", holds: true },
    { q: 0.99, tag: "AtMost", holds: true },
  ])
  expect(DurationBuckets.boundRatio).toBeCloseTo(1.0593, 4)
})

test("a quantile in the open last bucket says only that it lies above the bucket's lower bound", () => {
  expect(
    Option.map(
      DurationBuckets.quantile({ histogram: histogramFrom([2e12, 3e12, 4e12]), fraction: 0.5, max: 4e12 }),
      (estimate) => ({
        tag: kindOf(estimate),
        seconds: Math.round(estimate.nanos / 1e9),
      }),
    ),
  ).toEqual(Option.some({ tag: "Above", seconds: 944 }))
})

test("an empty histogram has no quantile", () => {
  expect(
    DurationBuckets.quantile({ histogram: DurationBuckets.ReducerSum.initialValue, fraction: 0.5, max: 0 }),
  ).toEqual(Option.none())
})
