import { Context, Effect, Schedule } from "effect"
import { runFixture } from "../../testing/run-fixture.ts"

class Greeter extends Context.Service<Greeter, { readonly greeting: string }>()("fixture/Greeter") {}

const pauseHere = Effect.sync(() => {
  // oxlint-disable-next-line no-debugger
  debugger
})

const tick = pauseHere.pipe(
  Effect.withSpan("fixture.inner", { attributes: { "fixture.attempt": 1 } }),
  Effect.withSpan("fixture.outer")
)

const program = Effect.gen(function* () {
  yield* Effect.forkChild(Effect.never)
  yield* tick.pipe(Effect.repeat(Schedule.spaced("50 millis")))
}).pipe(Effect.provideService(Greeter, { greeting: "hello" }))

runFixture(program)
