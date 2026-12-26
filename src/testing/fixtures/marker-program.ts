import { Array, Clock, Config, Console, Duration, Effect, Layer } from "effect"
import { DevTools } from "effect/devtools"

import { BunRuntime } from "@effect/platform-bun"
import { layerWebSocketConstructor } from "@efftui/devtools/bun-websocket-client.ts"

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
        Effect.andThen(Effect.sleep(Duration.millis(spacing))),
      ),
    { discard: true },
  )

  return yield* Effect.never
})

const devTools = Config.String("DEVTOOLS_URL").pipe(
  Effect.map((url) => DevTools.layerWebSocket(url).pipe(Layer.provide(layerWebSocketConstructor))),
  Layer.unwrap,
)

program.pipe(Effect.provide(devTools), BunRuntime.runMain)
