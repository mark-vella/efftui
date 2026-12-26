import { describe, expect } from "bun:test"
import * as Effect from "effect/Effect"
import * as Queue from "effect/Queue"
import * as Random from "effect/Random"
import * as Ref from "effect/Ref"

import { BunHttpServer, BunServices } from "@effect/platform-bun"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { PortUnavailable } from "./error.ts"
import { freePort } from "./free-port.ts"

const it = testEffect(BunServices.layer)

const heldPort = Effect.gen(function* () {
  const port = yield* freePort(Random.nextIntBetween(20_000, 32_000))

  yield* BunHttpServer.make({ hostname: "127.0.0.1", port })

  return port
})

describe("release free port", () => {
  it.live("skips a port another server holds and returns the next free candidate", () =>
    Effect.gen(function* () {
      const held = yield* heldPort
      const free = yield* freePort(Random.nextIntBetween(20_000, 32_000))
      const candidates = yield* Queue.unbounded<number>()

      yield* Queue.offerAll(candidates, [held, held, free])

      expect(yield* freePort(Queue.take(candidates))).toBe(free)
      expect(yield* Queue.size(candidates)).toBe(0)
    }),
  )

  it.live("fails with the held port after 21 draws that are all in use", () =>
    Effect.gen(function* () {
      const held = yield* heldPort
      const draws = yield* Ref.make(0)

      const error = yield* freePort(Ref.update(draws, (count) => count + 1).pipe(Effect.as(held))).pipe(Effect.flip)

      expect(error).toBeInstanceOf(PortUnavailable)
      expect(error).toMatchObject({ port: held, cause: { code: "EADDRINUSE" } })
      expect(yield* Ref.get(draws)).toBe(21)
    }),
  )
})
