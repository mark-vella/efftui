// at: ./bad.ts
// expect: effectrc/no-reflect-get x1
const token = Reflect.get(headers, "authorization")

// at: ./good.ts
// accept: effectrc/no-reflect-get
import * as Schema from "effect/Schema"

const parsed = Schema.decodeUnknownEffect(AuthHeaders)(headers)
