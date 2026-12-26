// at: ./bad.ts
// expect: effectrc/tagged-error-no-message-only x1
import * as Schema from "effect/Schema"

class LookupError extends Schema.TaggedError<LookupError, { readonly brand: unique symbol }>()("LookupError", {
  message: Schema.String,
}) {}

// at: ./good.ts
// accept: effectrc/tagged-error-no-message-only
import * as Schema from "effect/Schema"

class LookupError extends Schema.TaggedError<LookupError, { readonly brand: unique symbol }>()("LookupError", {
  accountId: Schema.String,
  reason: Schema.Literals(["not_found", "suspended"]),
}) {}
