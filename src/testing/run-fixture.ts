import * as Effect from "effect/Effect"

/** Waits for the parent to close stdin, then lets go of it, because an open stdin keeps the process running. */
const stdinClosed = Effect.callback<void>((resume) => {
  process.stdin.once("end", () => resume(Effect.void))
  process.stdin.resume()

  return Effect.sync(() => process.stdin.destroy())
})

export const runFixture = <A, E>(program: Effect.Effect<A, E>) =>
  Effect.runFork(program.pipe(Effect.raceFirst(stdinClosed)))
