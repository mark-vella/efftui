// at: ./bad.ts
// expect: effectrc/no-unbounded-concurrency x1
import * as Effect from "effect/Effect"

const users = Effect.forEach(ids, fetchUser, { concurrency: "unbounded" })

// at: ./good.ts
// accept: effectrc/no-unbounded-concurrency
import * as Effect from "effect/Effect"

const users = Effect.forEach(ids, fetchUser, { concurrency: 8 })
