// at: ./bad.ts
// expect: effectrc/no-dynamic-log-message x4
import * as Effect from "effect/Effect"

export const logAll = (email: string) =>
  Effect.all([
    Effect.logInfo(`signed in: ${email}`),
    Effect.logWarning(email),
    Effect.logError({ email }),
    Effect.logWithLevel("Info")("signed in: " + email),
  ])

// at: ./good.ts
// accept: effectrc/no-dynamic-log-message
import type * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"

export const logAll = (cause: Cause.Cause<string>) =>
  Effect.all([Effect.logInfo("health probe served"), Effect.logError("health probe failed", cause)])
