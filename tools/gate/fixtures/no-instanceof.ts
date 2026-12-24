// at: ./bad.ts
// expect: effectrc/no-instanceof x1
if (error instanceof NotFound) return null

// at: ./good.ts
// accept: effectrc/no-instanceof
import * as Schema from "effect/Schema"

if (Schema.is(NotFound)(error)) return null
