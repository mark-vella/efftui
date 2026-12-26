import * as Effect from "effect/Effect"
import * as Predicate from "effect/Predicate"

import { BunHttpServer } from "@effect/platform-bun"

import { PortUnavailable } from "./error.ts"

/** The first port from up to 21 draws of `candidate` that 127.0.0.1 could bind when checked. */
export const freePort = Effect.fn("Release.freePort")(
  function* (candidate: Effect.Effect<number>) {
    const port = yield* candidate

    yield* BunHttpServer.make({ hostname: "127.0.0.1", port }).pipe(
      Effect.scoped,
      Effect.catchDefect((cause) => Effect.fail(PortUnavailable.make({ port, cause }))),
    )

    return port
  },
  Effect.retry({ times: 20, while: Predicate.isTagged("Release.PortUnavailable") }),
)
