import * as Effect from "effect/Effect"

const stdinClosed = Effect.callback<void>((resume) => {
  process.stdin.once("end", () => resume(Effect.void))
  process.stdin.resume()
})

/** Ends the process itself, because under Bun an attached inspector can keep it running after the parent has gone. */
export const runFixture = <A, E>(program: Effect.Effect<A, E>) =>
  Effect.runFork(program.pipe(Effect.raceFirst(stdinClosed), Effect.ensuring(Effect.sync(() => process.exit(0)))))
