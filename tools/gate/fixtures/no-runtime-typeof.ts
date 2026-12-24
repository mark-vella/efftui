// at: ./bad.ts
// expect: effectrc/no-runtime-typeof x1
const normalize = (input: unknown) => (typeof input === "string" ? input.trim() : "")

// at: ./good.ts
// accept: effectrc/no-runtime-typeof
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

const normalize = (input: unknown) =>
  Schema.decodeUnknownEffect(Schema.String)(input).pipe(Effect.map((text) => text.trim()))
