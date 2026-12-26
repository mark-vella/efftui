// at: ./bad.ts
// expect: effectrc/require-cause-when-narrowing x1
import * as Effect from "effect/Effect"

fetchUser(id).pipe(Effect.mapError(() => LoadFailed.make({ id })))

// at: ./good.ts
// accept: effectrc/require-cause-when-narrowing
import * as Effect from "effect/Effect"

fetchUser(id).pipe(Effect.mapError((cause) => LoadFailed.make({ id, cause })))
