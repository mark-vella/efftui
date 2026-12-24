import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Ref from "effect/Ref"
import * as Schedule from "effect/Schedule"

import { runFixture } from "../../testing/run-fixture.ts"

const failingTask = (attempt: number) => Effect.die(new Error(`fixture defect ${attempt}`))

const supervise = (attempt: number) => Effect.forkChild(failingTask(attempt)).pipe(Effect.flatMap(Fiber.join))

const program = Effect.gen(function* () {
  const attempts = yield* Ref.make(0)

  yield* Ref.updateAndGet(attempts, (attempt) => attempt + 1).pipe(
    Effect.flatMap((attempt) => Effect.forkChild(supervise(attempt))),
    Effect.repeat(Schedule.spaced("50 millis")),
  )
})

runFixture(program)
