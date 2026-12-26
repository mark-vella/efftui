// at: ./bad.ts
// expect: effectrc/no-eager-acquire x1
import * as Effect from "effect/Effect"

const conn = openConnection()
const resource = Effect.acquireRelease(Effect.succeed(conn), (c) => close(c))

// at: ./good.ts
// accept: effectrc/no-eager-acquire
import * as Effect from "effect/Effect"

const resource = Effect.acquireRelease(
  Effect.sync(() => openConnection()),
  (c) => close(c),
)
