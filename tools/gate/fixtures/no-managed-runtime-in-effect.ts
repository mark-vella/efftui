// at: ./bad.ts
// expect: effectrc/no-managed-runtime-in-effect x1
import * as Effect from "effect/Effect"
import * as ManagedRuntime from "effect/ManagedRuntime"

const run = Effect.gen(function* () {
  const rt = ManagedRuntime.make(AppLive)
  return yield* Effect.promise(() => rt.runPromise(task))
})

// at: ./good.ts
// accept: effectrc/no-managed-runtime-in-effect
import * as Effect from "effect/Effect"

const run = task.pipe(Effect.provide(AppLive))
