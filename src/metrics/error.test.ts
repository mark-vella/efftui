import { expect, test } from "bun:test"
import * as Duration from "effect/Duration"

import { renderedError } from "@efftui/testing/log-lines.ts"

import { InvalidPollInterval } from "./error.ts"

test("a logged InvalidPollInterval names the interval", () => {
  const line = renderedError(InvalidPollInterval.make({ interval: Duration.millis(-5) }))

  return expect(line).resolves.toStartWith(
    String.raw`level=ERROR message=failed cause="MetricsPoller.InvalidPollInterval: Metrics polling interval must be positive and finite; received -5ms\n`,
  )
})
