import * as Effect from "effect/Effect"
import * as Metric from "effect/Metric"
import * as DevTools from "effect/devtools/DevTools"

import { runFixture } from "@efftui/testing/run-fixture.ts"

const requestsServed = Metric.counter("fixture.requests")

// The layer is provided here because this file is the whole program of the process src/testing/serve-process.ts starts.
const program = Effect.gen(function* () {
  yield* Metric.update(requestsServed, 3)
  yield* Effect.sleep("10 millis").pipe(Effect.withSpan("fixture.request"))

  return yield* Effect.never
}).pipe(Effect.provide(DevTools.layer(process.argv[2])))

runFixture(program)
