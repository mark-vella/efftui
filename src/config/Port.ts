import * as Schema from "effect/Schema"

export const Port = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 65_535 }))
