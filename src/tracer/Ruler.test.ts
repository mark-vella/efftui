import { describe, expect, test } from "bun:test"
import * as Arbitrary from "effect/Arbitrary"
import * as BigInt from "effect/BigInt"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { it } from "@efftui/testing/effect-test.ts"

import { ruler } from "./Ruler.ts"
import * as ViewWindow from "./ViewWindow.ts"
import { cells } from "./bars.ts"

const windowOf = (start: bigint, end: bigint) => Option.getOrThrow(ViewWindow.make({ start, end }))

const origin = 1_790_000_000_000_000_000n

const int = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })))

const fillsItsWidth = (input: {
  readonly startDigits: number
  readonly startPower: number
  readonly lengthDigits: number
  readonly lengthPower: number
  readonly width: number
}) => {
  const start = origin + BigInt.BigInt(input.startDigits) * 10n ** BigInt.BigInt(input.startPower)
  const length = BigInt.BigInt(input.lengthDigits) * 10n ** BigInt.BigInt(input.lengthPower)

  return ruler(windowOf(start, start + length), cells(input.width), origin).length === input.width
}

describe("Ruler.ruler", () => {
  test("a 1 µs window 40 cells wide ticks every 200 ns, the finest step whose labels keep a gap", () => {
    expect(ruler(windowOf(1000n, 2000n), cells(40), 1000n)).toBe("▏0µs    ▏0.2µs  ▏0.4µs  ▏0.6µs  ▏0.8µs  ")
  })

  test("labels count from the origin rather than the window's start", () => {
    expect(ruler(windowOf(origin + 3_000_000n, origin + 5_000_000n), cells(60), origin + 1_000_000n)).toBe(
      "▏2ms           ▏2.5ms         ▏3ms           ▏3.5ms         ",
    )
  })

  test("a tick too close to the right edge keeps its mark and drops the label that would not fit", () => {
    expect(ruler(windowOf(origin, origin + 3_501_000n), cells(52), origin)).toBe(
      "▏0ms   ▏0.5ms ▏1ms    ▏1.5ms ▏2ms    ▏2.5ms ▏3ms   ▏",
    )
  })

  test("a label that would only partly fit at the right edge is dropped whole rather than clipped", () => {
    expect(ruler(windowOf(origin, origin + 3_600_000n), cells(52), origin)).toBe(
      "▏0ms   ▏0.5ms ▏1ms   ▏1.5ms ▏2ms    ▏2.5ms ▏3ms   ▏ ",
    )
  })

  test("a label one cell too long for the right edge is dropped", () => {
    expect(ruler(windowOf(origin, origin + 3_150_000n), cells(52), origin)).toBe(
      "▏0ms    ▏0.5ms  ▏1ms    ▏1.5ms   ▏2ms    ▏2.5ms  ▏  ",
    )
  })

  test("a label that ends exactly on the right edge is kept", () => {
    expect(ruler(windowOf(origin, origin + 3_200_000n), cells(52), origin)).toBe(
      "▏0ms    ▏0.5ms  ▏1ms    ▏1.5ms  ▏2ms    ▏2.5ms  ▏3ms",
    )
  })

  test("a two-hour window counts in seconds", () => {
    expect(ruler(windowOf(origin, origin + 7_200_000_000_000n), cells(40), origin)).toBe(
      "▏0s        ▏2000s     ▏4000s     ▏6000s ",
    )
  })

  test("a window with no round step inside it draws a blank ruler its full width", () => {
    expect(ruler(windowOf(origin + 3_300_000n, origin + 3_800_000n), cells(4), origin)).toBe("    ")
    expect(ruler(windowOf(origin + 1_000_000_100n, origin + 1_000_003_100n), cells(16), origin)).toBe(
      "                ",
    )
  })

  test("a step with no tick inside the window is passed over for the next step that has one", () => {
    expect(ruler(windowOf(origin + 950_000n, origin + 960_000n), cells(6), origin)).toBe("▏950µs")
  })

  it.effect("the ruler is exactly its width for any window of at least 1 µs", () =>
    Effect.gen(function* () {
      const windows = Arbitrary.all({
        startDigits: int(-999, 999),
        startPower: int(0, 10),
        lengthDigits: int(1, 999),
        lengthPower: int(3, 10),
        width: int(1, 60),
      })

      const result = yield* Arbitrary.checkEffect(windows, fillsItsWidth, { runs: 2000 })

      expect(Arbitrary.formatCheckFailure(result)).toBeUndefined()
    }),
  )

  test("no width draws no ruler", () => {
    expect(ruler(windowOf(1000n, 2000n), cells(0), 1000n)).toBe("")
  })
})
