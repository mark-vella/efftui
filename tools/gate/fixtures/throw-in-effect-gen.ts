// at: ./bad.ts
// expect: effectrc/throw-in-effect-gen x1
import * as Effect from "effect/Effect"

const parse = Effect.gen(function* () {
  if (!valid) throw new Error("invalid")
  return value
})

// at: ./good.ts
// accept: effectrc/throw-in-effect-gen
import * as Effect from "effect/Effect"

const parse = Effect.gen(function* () {
  if (!valid) return yield* Effect.fail(InvalidInput.make({ input }))
  return value
})
