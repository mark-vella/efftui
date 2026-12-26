// at: ./bad.ts
// expect: effectrc/no-point-free-log x1
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"

const logAll = Effect.forEach(messages, Console.log)

// at: ./good.ts
// accept: effectrc/no-point-free-log
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"

const logAll = Effect.forEach(messages, (message) => Console.log(message), { concurrency: 4 })
