import * as Schema from "effect/Schema"

import { Port } from "@efftui/config/Port.ts"

export class StateUnavailable extends Schema.TaggedError<StateUnavailable, { readonly brand: unique symbol }>()(
  "StateUnavailable",
  {
    port: Port,
    detail: Schema.String,
    cause: Schema.Defect().pipe(Schema.optionalKey),
  },
) {
  override get message() {
    return `efftui could not use its state directory for the session on port ${this.port}: ${this.detail}`
  }
}
