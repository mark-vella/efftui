// at: ./bad.ts
// expect: effectrc/no-manual-effect-error-tag x1
import * as Effect from "effect/Effect"

program.pipe(Effect.catch((e) => (e._tag === "NotFound" ? Effect.succeed(null) : Effect.fail(e))))

// at: ./good.ts
// accept: effectrc/no-manual-effect-error-tag
import * as Effect from "effect/Effect"

program.pipe(Effect.catchTag("NotFound", () => Effect.succeed(null)))
