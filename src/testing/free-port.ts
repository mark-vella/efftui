import * as Effect from "effect/Effect"
import * as Random from "effect/Random"

import * as BunWebSocketServer from "@efftui/devtools/bun-websocket-server.ts"

/**
 * A port that was free when checked, drawn from 20000-32000. That band is below the ephemeral ranges of Linux
 * (32768-60999) and macOS (49152-65535), so a parallel process binding port 0 is not handed it between the check and
 * the caller's own bind.
 */
export const freePort = Random.nextIntBetween(20_000, 32_000).pipe(
  Effect.flatMap((port) => BunWebSocketServer.make(port).pipe(Effect.as(port), Effect.scoped)),
  Effect.retry({ times: 20 }),
  Effect.orDie,
)

export const pickFreePort = () => Effect.runPromise(freePort)
