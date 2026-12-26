// at: ./bad.ts
// expect: effectrc/no-chained-type-assertions x1
const user = raw as unknown as User

// at: ./good.ts
// accept: effectrc/no-chained-type-assertions
import * as Schema from "effect/Schema"

const decodeUser = Schema.decodeUnknownEffect(UserSchema)(raw)
