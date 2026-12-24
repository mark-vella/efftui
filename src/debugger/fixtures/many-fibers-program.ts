import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Schedule from "effect/Schedule"

import { runFixture } from "../../testing/run-fixture.ts"

const fiberCount = 300

const pauseHere = Effect.sync(() => {
  // oxlint-disable-next-line no-debugger -- the debugger tests attach the inspector, which pauses the program at this statement
  debugger
})

const sleeper = (index: number) =>
  Effect.never.pipe(Effect.withSpan(`fixture.sleeper.${index}`, { attributes: { "fixture.index": index } }))

const nested = (index: number) =>
  Effect.forkChild(Effect.forkChild(sleeper(index)).pipe(Effect.andThen(Effect.never))).pipe(
    Effect.andThen(Effect.never),
  )

const forked = (index: number) => {
  if (index % 10 === 0) {
    return Effect.forkChild(nested(index))
  }

  if (index % 7 === 0) {
    return Effect.forkChild(Effect.uninterruptible(sleeper(index)))
  }

  return Effect.forkChild(sleeper(index))
}

const program = Effect.gen(function* () {
  yield* Effect.forEach(Array.range(1, fiberCount), forked, { discard: true })
  yield* pauseHere.pipe(Effect.withSpan("fixture.pause"), Effect.repeat(Schedule.spaced("250 millis")))
})

runFixture(program)
