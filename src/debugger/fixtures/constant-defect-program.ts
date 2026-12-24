import * as Effect from "effect/Effect"

import { runFixture } from "../../testing/run-fixture.ts"

const constantDefect = new Error("constant defect")

const program = Effect.forkChild(Effect.die(constantDefect)).pipe(
  Effect.andThen(Effect.sleep("50 millis")),
  Effect.forever,
)

runFixture(program)
