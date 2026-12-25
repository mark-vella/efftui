import { describe, expect, expectTypeOf, test } from "bun:test"
import * as Array from "effect/Array"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import * as ViewWindow from "./ViewWindow.ts"

const windowOf = (start: bigint, end: bigint) => Option.getOrThrow(ViewWindow.make({ start, end }))

const bounds = windowOf(1_000_000n, 2_000_000n)

const window = windowOf(1_200_000n, 1_600_000n)

const zoomIn = ViewWindow.ZoomFactor(0.5)

const zoomOut = ViewWindow.ZoomFactor(2)

describe("ViewWindow.make", () => {
  test("a window must end after it starts", () => {
    expect(ViewWindow.make({ start: 1500n, end: 1501n })).toEqual(Option.some(windowOf(1500n, 1501n)))
    expect(ViewWindow.make({ start: 1500n, end: 1500n })).toEqual(Option.none())
    expect(ViewWindow.make({ start: 1500n, end: 1400n })).toEqual(Option.none())
  })

  test("a plain range becomes a window only through a window constructor", () => {
    const plain = { start: 1_500_000n, end: 1_500_000n }

    expectTypeOf(plain).not.toExtend<ViewWindow.TimeWindow>()
    expect(ViewWindow.clamp(plain, bounds)).toEqual(windowOf(1_500_000n, 1_501_000n))
  })
})

describe("ViewWindow.TimeWindowSchema", () => {
  test("decodes a window only when it ends after it starts", () => {
    const decode = Schema.decodeUnknownOption(ViewWindow.TimeWindowSchema)

    expect(decode({ start: 1500n, end: 1501n })).toEqual(Option.some(windowOf(1500n, 1501n)))
    expect([decode({ start: 1500n, end: 1500n }), decode({ start: 1501n, end: 1500n })]).toEqual([
      Option.none(),
      Option.none(),
    ])
  })
})

describe("ViewWindow factors", () => {
  test("a zoom factor is positive and at most a million; a pan fraction is at most a million either way", () => {
    expect(
      Array.map([0.5, 2, 1e6, 0, -1, 1e303, Number.NaN, Number.POSITIVE_INFINITY], (factor) =>
        ViewWindow.ZoomFactor.is(factor),
      ),
    ).toEqual([true, true, true, false, false, false, false, false])
    expect(
      Array.map([-0.25, 0, 1e6, -1e6, 1e303, -1e303, Number.NaN, Number.NEGATIVE_INFINITY], (fraction) =>
        ViewWindow.PanFraction.is(fraction),
      ),
    ).toEqual([true, true, true, true, false, false, false, false])
  })

  test("the largest zoom factor shows the whole trace and the largest pan stops at either end", () => {
    expect(ViewWindow.zoom({ window, bounds, factor: ViewWindow.ZoomFactor(1e6), focus: 1_400_000n })).toEqual(bounds)
    expect(ViewWindow.pan({ window, bounds, fraction: ViewWindow.PanFraction(1e6) })).toEqual(
      windowOf(1_600_000n, 2_000_000n),
    )
    expect(ViewWindow.pan({ window, bounds, fraction: ViewWindow.PanFraction(-1e6) })).toEqual(
      windowOf(1_000_000n, 1_400_000n),
    )
  })
})

describe("ViewWindow.clamp", () => {
  test("a window inside the bounds is unchanged", () => {
    expect(ViewWindow.clamp(window, bounds)).toEqual(window)
  })

  test("a window past either end slides back inside and keeps its length", () => {
    expect(ViewWindow.clamp({ start: 1_900_000n, end: 2_100_000n }, bounds)).toEqual(windowOf(1_800_000n, 2_000_000n))
    expect(ViewWindow.clamp({ start: 900_000n, end: 1_100_000n }, bounds)).toEqual(windowOf(1_000_000n, 1_200_000n))
  })

  test("a window longer than the trace becomes the whole trace", () => {
    expect(ViewWindow.clamp({ start: 0n, end: 5_000_000n }, bounds)).toEqual(bounds)
  })

  test("a window shorter than a microsecond, or inverted, widens to one", () => {
    expect(ViewWindow.clamp({ start: 1_500_000n, end: 1_500_100n }, bounds)).toEqual(windowOf(1_500_000n, 1_501_000n))
    expect(ViewWindow.clamp({ start: 1_500_000n, end: 1_400_000n }, bounds)).toEqual(windowOf(1_500_000n, 1_501_000n))
  })

  test("a trace shorter than a microsecond is shown whole", () => {
    const shortTrace = windowOf(10n, 510n)

    expect(ViewWindow.clamp({ start: 10n, end: 20n }, shortTrace)).toEqual(shortTrace)
  })

  test("clamping twice equals clamping once", () => {
    const ranges = [window, { start: 0n, end: 50n }, { start: 1_999_999n, end: 9_000_000n }, { start: 6n, end: 5n }]

    for (const range of ranges) {
      const once = ViewWindow.clamp(range, bounds)

      expect(ViewWindow.clamp(once, bounds)).toEqual(once)
    }
  })
})

describe("ViewWindow.zoom", () => {
  test("zooming in by half around the centre keeps the centre", () => {
    expect(ViewWindow.zoom({ window, bounds, factor: zoomIn, focus: 1_400_000n })).toEqual(
      windowOf(1_300_000n, 1_500_000n),
    )
  })

  test("the focus time keeps its position within the window", () => {
    expect(ViewWindow.zoom({ window, bounds, factor: zoomIn, focus: 1_300_000n })).toEqual(
      windowOf(1_250_000n, 1_450_000n),
    )
  })

  test("zooming in then out by the inverse factor around the same focus restores the window", () => {
    const zoomedIn = ViewWindow.zoom({ window, bounds, factor: zoomIn, focus: 1_300_000n })

    expect(ViewWindow.zoom({ window: zoomedIn, bounds, factor: zoomOut, focus: 1_300_000n })).toEqual(window)
  })

  test("zooming out stops at the whole trace", () => {
    const once = ViewWindow.zoom({ window, bounds, factor: zoomOut, focus: 1_400_000n })

    expect(once).toEqual(windowOf(1_000_000n, 1_800_000n))
    expect(ViewWindow.zoom({ window: once, bounds, factor: zoomOut, focus: 1_400_000n })).toEqual(bounds)
  })

  test("zooming in stops at one microsecond", () => {
    expect(
      ViewWindow.zoom({
        window: windowOf(1_000_000n, 1_004_000n),
        bounds,
        factor: ViewWindow.ZoomFactor(0.1),
        focus: 1_000_000n,
      }),
    ).toEqual(windowOf(1_000_000n, 1_001_000n))
  })

  test("a focus outside the window anchors at the nearest window edge", () => {
    expect(ViewWindow.zoom({ window, bounds, factor: zoomIn, focus: 0n })).toEqual(windowOf(1_200_000n, 1_400_000n))
  })
})

describe("ViewWindow.pan", () => {
  test("panning moves the window by a fraction of its length", () => {
    expect(ViewWindow.pan({ window, bounds, fraction: ViewWindow.PanFraction(0.25) })).toEqual(
      windowOf(1_300_000n, 1_700_000n),
    )
    expect(ViewWindow.pan({ window, bounds, fraction: ViewWindow.PanFraction(-0.5) })).toEqual(
      windowOf(1_000_000n, 1_400_000n),
    )
  })

  test("panning past the end of the trace stops at the end", () => {
    expect(ViewWindow.pan({ window, bounds, fraction: ViewWindow.PanFraction(2) })).toEqual(
      windowOf(1_600_000n, 2_000_000n),
    )
  })

  test("panning right then left by the same fraction restores the window", () => {
    const right = ViewWindow.pan({ window, bounds, fraction: ViewWindow.PanFraction(0.25) })

    expect(ViewWindow.pan({ window: right, bounds, fraction: ViewWindow.PanFraction(-0.25) })).toEqual(window)
  })
})
