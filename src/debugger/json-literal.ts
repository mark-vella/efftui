import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

const encodeLiteral = Schema.encodeResult(Schema.fromJsonString(Schema.Json))

/** `value` as compact JSON text, which is also a JavaScript literal that debuggee source can carry. */
export const jsonLiteral = (value: Schema.Json): string => Result.getOrThrow(encodeLiteral(value))
