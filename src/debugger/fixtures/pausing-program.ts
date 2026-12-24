import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Schedule from "effect/Schedule"

import { runFixture } from "../../testing/run-fixture.ts"

class Greeter extends Context.Service<Greeter, { readonly greeting: string }>()("fixture/Greeter") {}

const pauseHere = Effect.sync(() => {
  // oxlint-disable-next-line no-debugger -- the debugger tests attach the inspector, which pauses the program at this statement
  debugger
})

const tick = pauseHere.pipe(
  Effect.withSpan("fixture.inner", { attributes: { "fixture.attempt": 1 } }),
  Effect.withSpan("fixture.outer"),
)

const program = Effect.gen(function* () {
  yield* Effect.forkChild(Effect.never)
  yield* tick.pipe(Effect.repeat(Schedule.spaced("50 millis")))
}).pipe(Effect.provideService(Greeter, { greeting: "hello" }))

runFixture(program)
