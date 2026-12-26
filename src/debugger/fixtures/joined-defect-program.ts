import { Effect, Fiber, Ref, Schedule } from "effect"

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
