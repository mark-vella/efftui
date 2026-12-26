// at: ./bad.test.ts
// expect: effectrc/no-fixed-wait-in-tests x1
import * as Effect from "effect/Effect"

const wait = Effect.gen(function* () {
  yield* Effect.sleep("500 millis")
})

// at: ./good.test.ts
// accept: effectrc/no-fixed-wait-in-tests
import * as Effect from "effect/Effect"
import * as TestClock from "effect/testing/TestClock"

const wait = Effect.gen(function* () {
  yield* TestClock.adjust("500 millis")
})
