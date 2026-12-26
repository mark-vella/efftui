// at: ./bad.ts
// expect: effectrc/no-per-call-cache-construction x1
import * as Cache from "effect/Cache"
import * as Effect from "effect/Effect"

const fetchUser = (id: string) => Effect.succeed(id)

export const getUser = Effect.fn("getUser")(function* (id: string) {
  const cache = yield* Cache.make({ capacity: 100, lookup: fetchUser })

  return yield* Cache.get(cache, id)
})

// at: ./good.ts
// accept: effectrc/no-per-call-cache-construction
import * as Cache from "effect/Cache"
import * as Effect from "effect/Effect"

const fetchUser = (id: string) => Effect.succeed(id)

export const makeUsers = Effect.gen(function* () {
  const cache = yield* Cache.make({ capacity: 100, lookup: fetchUser })

  return { getUser: (id: string) => Cache.get(cache, id) }
})
