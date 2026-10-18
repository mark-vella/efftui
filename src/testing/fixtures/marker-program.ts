import { BunRuntime } from "@effect/platform-bun"
import { Array, Clock, Config, Console, Duration, Effect } from "effect"
import { DevTools } from "effect/devtools"

/**
 * A DevTools client of `DEVTOOLS_URL` that ends `MARKERS` root spans named `marker-<n>`, `SPACING_MILLIS` apart, and
 * prints `{ "marker": n, "endedAt": <epoch millis> }` once each has ended. It then stays connected until signalled.
 */
const program = Effect.gen(function* () {
  const markers = yield* Config.Int("MARKERS")
  const spacing = yield* Config.Int("SPACING_MILLIS")

  yield* Effect.forEach(
    Array.range(1, markers),
    (marker) =>
      Effect.void.pipe(
        Effect.withSpan(`marker-${marker}`),
        Effect.andThen(Clock.currentTimeMillis),
        Effect.flatMap((endedAt) => Console.log(JSON.stringify({ marker, endedAt }))),
        Effect.andThen(Effect.sleep(Duration.millis(spacing)))
      ),
    { discard: true }
  )

  return yield* Effect.never
})

const url = Config.String("DEVTOOLS_URL")

BunRuntime.runMain(Effect.flatMap(url, (devtools) => program.pipe(Effect.provide(DevTools.layer(devtools)))))
