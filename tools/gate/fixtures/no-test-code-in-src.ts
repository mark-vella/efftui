// at: ./src/bad.ts
// expect: effectrc/no-test-code-in-src x1
import * as Layer from "effect/Layer"

export const layerTest = Layer.succeed(Mailer, fakeMailer)

// at: ./src/good.ts
// accept: effectrc/no-test-code-in-src
import * as Layer from "effect/Layer"

export const MailerTest = Layer.succeed(Mailer, fakeMailer)
