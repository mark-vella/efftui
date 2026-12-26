---
name: test-effects-with-effect-vitest
subject: >-
  Tests whose code under test returns an Effect or acquires scoped resources.
requirement: >-
  Write them with `@effect/vitest`: `it.effect` (or `it.live` and `it.layer`
  where they fit; both `it.effect` and `it.live` already provide a fresh
  `Scope` in `@effect/vitest` 4) around an `Effect.gen` body, `assert` from
  `@effect/vitest` for values, and `deepStrictEqual` from
  `@effect/vitest/utils` for errors and causes. Do not mix top-level `expect`
  into an `it.effect` body (`effectrc/no-effect-run-in-tests` enforces running through
  `@effect/vitest`, and `effectrc/no-fixed-wait-in-tests` guards `TestClock` usage).
applicability: >-
  Does not apply to tests of plain functions that return no Effect, or to
  Playwright specs, which drive a browser and use Playwright's own `test` and
  `expect`. In concurrent tests, `ctx.expect` from the test callback remains
  appropriate for test-local snapshots and assertion counts.
purpose: >-
  `it.effect` provides `TestClock` and the test services, scopes and
  interrupts the test's fibers, and reports a failure with its full Cause, so
  a test reads as one Effect from setup to assertion. A test that runs the
  Effect itself loses the test clock, leaks fibers past the test, and reports
  a rejected promise instead of the typed failure.
---
```ts
// Instead of
import { expect, it } from "vitest"

it("refuses an expired invitation", async () => {
  const exit = await Effect.runPromiseExit(open(token).pipe(Effect.provide(layer)))
  expect(Exit.isFailure(exit)).toBe(true)
})

// Write. `layer` provides the services, because `strictEffectProvide` rejects `Effect.provide` in a test.
import { layer } from "@effect/vitest"
import { deepStrictEqual } from "@effect/vitest/utils"

layer(invitationsTestLayer)((it) => {
  it.effect("refuses an expired invitation", () =>
    Effect.gen(function* () {
      yield* TestClock.adjust("8 days")

      const error = yield* Effect.flip(open(token))

      deepStrictEqual(error, InvitationExpired.make({ token }))
    }),
  )
})
```
