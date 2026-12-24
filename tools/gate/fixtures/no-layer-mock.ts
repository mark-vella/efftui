// at: ./bad.test.ts
// expect: effectrc/no-layer-mock x1
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

const MailerTest = Layer.mock(Mailer, { send: () => Effect.void })

// at: ./good.test.ts
// accept: effectrc/no-layer-mock
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

const MailerTest = Layer.succeed(Mailer, Mailer.of({ send: () => Effect.void, flush: () => Effect.die("MailerFake: flush is not supported") }))
