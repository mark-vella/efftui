import * as Duration from "effect/Duration"
import * as Schema from "effect/Schema"

export class InvalidPollInterval extends Schema.TaggedError<InvalidPollInterval, { readonly brand: unique symbol }>()(
  "MetricsPoller.InvalidPollInterval",
  {
    interval: Schema.Duration,
  },
) {
  override get message() {
    return `Metrics polling interval must be positive and finite; received ${Duration.format(this.interval)}`
  }
}
