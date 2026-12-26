// at: ./bad.ts
// expect: effectrc/hoist-schema-compile x1
import * as Schema from "effect/Schema"

const parseUser = (raw: unknown) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ id: Schema.String })))(raw)

// at: ./good.ts
// accept: effectrc/hoist-schema-compile
import * as Schema from "effect/Schema"

const UserSchema = Schema.Struct({ id: Schema.String })
const decodeUser = Schema.decodeUnknownEffect(Schema.fromJsonString(UserSchema))
const parseUser = (raw: unknown) => decodeUser(raw)
