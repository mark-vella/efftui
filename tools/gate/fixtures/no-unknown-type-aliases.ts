// at: ./bad.ts
// expect: effectrc/no-unknown-type-aliases x1
type JsonPayload = unknown

// at: ./good.ts
// accept: effectrc/no-unknown-type-aliases
import * as Schema from "effect/Schema"

const JsonPayload = Schema.JsonObject
type JsonPayload = typeof JsonPayload.Type
