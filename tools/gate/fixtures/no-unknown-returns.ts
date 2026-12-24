// at: ./bad.ts
// expect: effectrc/no-unknown-returns x1
const readConfig = (): unknown => JSON.parse(raw)

// at: ./good.ts
// accept: effectrc/no-unknown-returns
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

const readConfig = (): Effect.Effect<AppConfig, Schema.SchemaError> =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(AppConfig))(raw)
