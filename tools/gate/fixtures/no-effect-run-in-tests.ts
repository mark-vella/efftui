// at: ./bad.test.ts
// expect: effectrc/no-effect-run-in-tests x1
import * as Effect from "effect/Effect"
import { expect, it } from "@effect/vitest"

it("loads user", async () => {
  const user = await Effect.runPromise(loadUser("1"))
  expect(user.id).toBe("1")
})

// at: ./good.test.ts
// accept: effectrc/no-effect-run-in-tests
import * as Effect from "effect/Effect"
import { assert, it } from "@effect/vitest"

it.effect("loads user", () =>
  Effect.gen(function* () {
    const user = yield* loadUser("1")
    assert.strictEqual(user.id, "1")
  }),
)
