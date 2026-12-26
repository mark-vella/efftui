// at: ./bad.ts
// expect: effectrc/no-service-constructor-imports x1
import * as Effect from "effect/Effect"

import { makeMailer } from "./Mailer.ts"
const send = Effect.gen(function* () {
  const mailer = yield* makeMailer
  return yield* mailer.send(email)
})

// at: ./good.ts
// accept: effectrc/no-service-constructor-imports
import * as Effect from "effect/Effect"

import { Mailer } from "./Mailer.ts"
const send = Effect.gen(function* () {
  const mailer = yield* Mailer
  return yield* mailer.send(email)
})
