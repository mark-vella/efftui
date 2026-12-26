import * as BigInt from "effect/BigInt"
import * as Brand from "effect/Brand"
import * as Function from "effect/Function"
import type * as Option from "effect/Option"
import * as Schema from "effect/Schema"

/** A span of time in nanoseconds with an exclusive `end`; it may be empty or inverted until `clamp` makes it a `TimeWindow`. */
export type TimeRange = {
  readonly start: bigint
  readonly end: bigint
}

/**
 * A view window: a time range whose `end` is after `start`. Only `make`,
 * `clamp`, `zoom`, `pan` and `TimelineLayout.traceBounds` build one.
 */
export type TimeWindow = Brand.Branded<TimeRange, "TimeWindow">

const TimeWindow = Brand.make<TimeWindow>((range) => range.end > range.start)

/** Accepts a window only when its `end` is after its `start`. */
export const TimeWindowSchema = Schema.Struct({ start: Schema.BigInt, end: Schema.BigInt }).pipe(
  Schema.fromBrand("TimeWindow", TimeWindow),
)

export const maxFactor = 1_000_000

/** A positive multiplier of the window length, at most `maxFactor`; below 1 zooms in. */
export type ZoomFactor = Brand.Branded<number, "ZoomFactor">

export const ZoomFactor = Brand.check<ZoomFactor>(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(maxFactor))

/** A share of the window length within `maxFactor` either way; negative pans towards earlier time. */
export type PanFraction = Brand.Branded<number, "PanFraction">

export const PanFraction = Brand.check<PanFraction>(Schema.isBetween({ minimum: -maxFactor, maximum: maxFactor }))

export const minWindowNanos = 1000n

const factorPrecision = 1_000_000

/** None unless `end` is after `start`. */
export const make = (range: TimeRange): Option.Option<TimeWindow> => TimeWindow.option(range)

export const length = (range: TimeRange): bigint => range.end - range.start

const scale = (nanos: bigint, factor: number): bigint =>
  (nanos * BigInt.BigInt(Math.round(factor * factorPrecision))) / BigInt.BigInt(factorPrecision)

const fitLength = (nanos: bigint, bounds: TimeWindow): bigint =>
  BigInt.clamp(nanos, { minimum: BigInt.min(minWindowNanos, length(bounds)), maximum: length(bounds) })

const place = (start: bigint, within: { readonly nanos: bigint; readonly bounds: TimeWindow }): TimeWindow => {
  const placed = BigInt.clamp(start, { minimum: within.bounds.start, maximum: within.bounds.end - within.nanos })

  return TimeWindow({ start: placed, end: placed + within.nanos })
}

/**
 * Moves any range inside `bounds` as a window, keeping its length unless that
 * length is longer than the bounds or shorter than `minWindowNanos` (or the
 * bounds, when they are shorter still).
 */
export const clamp: {
  (bounds: TimeWindow): (range: TimeRange) => TimeWindow
  (range: TimeRange, bounds: TimeWindow): TimeWindow
} = Function.dual(2, (range: TimeRange, bounds: TimeWindow): TimeWindow =>
  place(range.start, { nanos: fitLength(length(range), bounds), bounds }),
)

/**
 * Scales the window length by `factor` while the `focus` time, clamped into
 * the window, keeps its position on screen. Zooming out stops at the bounds,
 * which is fit-to-trace.
 */
export const zoom = (view: {
  readonly window: TimeWindow
  readonly bounds: TimeWindow
  readonly factor: ZoomFactor
  readonly focus: bigint
}): TimeWindow => {
  const anchor = BigInt.clamp(view.focus, { minimum: view.window.start, maximum: view.window.end })
  const zoomed = fitLength(scale(length(view.window), view.factor), view.bounds)

  return place(anchor - ((anchor - view.window.start) * zoomed) / length(view.window), {
    nanos: zoomed,
    bounds: view.bounds,
  })
}

export const pan = (view: {
  readonly window: TimeWindow
  readonly bounds: TimeWindow
  readonly fraction: PanFraction
}): TimeWindow => {
  const shift = scale(length(view.window), view.fraction)

  return clamp({ start: view.window.start + shift, end: view.window.end + shift }, view.bounds)
}
