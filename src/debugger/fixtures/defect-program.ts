import * as Context from "effect/Context"
import * as Effect from "effect/Effect"

import { runFixture } from "../../testing/run-fixture.ts"

class Greeter extends Context.Service<Greeter, { readonly greeting: string }>()(
  "@markvella/efftui/debugger/fixtures/defect-program/Greeter",
) {}

const failingTask = Effect.die(new Error("fixture defect")).pipe(Effect.withSpan("fixture.defect"))

const program = Effect.forkChild(failingTask).pipe(
  Effect.withSpan("fixture.worker"),
  Effect.andThen(Effect.sleep("50 millis")),
  Effect.forever,
  Effect.provideService(Greeter, { greeting: "hello" }),
)

runFixture(program)
