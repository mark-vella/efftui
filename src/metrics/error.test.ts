import { expect, test } from "bun:test"
import * as Duration from "effect/Duration"

import { renderedError } from "@efftui/testing/log-lines.ts"

import { InvalidPollInterval } from "./error.ts"

test("a logged InvalidPollInterval names the interval", async () => {
  const line = await renderedError(InvalidPollInterval.make({ interval: Duration.millis(-5) }))

  expect(line).toStartWith(
    String.raw`level=ERROR message=failed cause="MetricsPoller.InvalidPollInterval: Metrics polling interval must be positive and finite; received -5ms\n`,
  )
})
