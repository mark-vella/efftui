import { describe, expect, test } from "bun:test"
import * as DateTime from "effect/DateTime"

import { elapsedSince } from "./elapsed.ts"

const connectedAt = DateTime.makeUnsafe("2026-10-01T12:00:00Z")

const at = (iso: string) => elapsedSince(connectedAt, DateTime.makeUnsafe(iso))

describe("elapsedSince", () => {
  test("shows the largest whole unit that has elapsed", () => {
    expect(at("2026-10-01T12:00:00.400Z")).toBe("0s")
    expect(at("2026-10-01T12:00:42Z")).toBe("42s")
    expect(at("2026-10-01T12:05:59Z")).toBe("5m")
    expect(at("2026-10-01T15:30:00Z")).toBe("3h")
    expect(at("2026-10-03T13:00:00Z")).toBe("2d")
  })

  test("a clock that has not yet caught up with the connection reads as no time elapsed", () => {
    expect(at("2026-10-01T11:59:59Z")).toBe("0s")
  })
})
