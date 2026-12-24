// at: ./bad.ts
// expect: effectrc/prefer-tagged-error-handling x1
import * as Effect from "effect/Effect"
import * as Predicate from "effect/Predicate"

program.pipe(Effect.catch((e) => (Predicate.isTagged(e, "NotFound") ? Effect.void : Effect.fail(e))))

// at: ./good.ts
// accept: effectrc/prefer-tagged-error-handling
import * as Effect from "effect/Effect"

program.pipe(Effect.catchTag("NotFound", () => Effect.void))
