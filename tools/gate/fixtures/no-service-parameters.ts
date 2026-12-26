// at: ./bad.ts
// expect: effectrc/no-service-parameters x1
import type * as Context from "effect/Context"

export const send = (context: Context.Context<never>, to: string) => [context, to]

// at: ./good.ts
// accept: effectrc/no-service-parameters
import * as Effect from "effect/Effect"

export const send = Effect.fn("send")(function* (to: string) {
  yield* Effect.void

  return to
})
