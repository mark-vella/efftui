import { Effect, Metric } from "effect"
import { DevTools } from "effect/devtools"

import { runFixture } from "@efftui/testing/run-fixture.ts"

const requestsServed = Metric.counter("fixture.requests")

const program = Effect.gen(function* () {
  yield* Metric.update(requestsServed, 3)
  yield* Effect.sleep("10 millis").pipe(Effect.withSpan("fixture.request"))

  return yield* Effect.never
  // oxlint-disable-next-line effecttsgo/strict-effect-provide -- this file is the entry point of the process src/testing/serve-process.ts starts, and this is its whole program
}).pipe(Effect.provide(DevTools.layer(process.argv[2])))

runFixture(program)
