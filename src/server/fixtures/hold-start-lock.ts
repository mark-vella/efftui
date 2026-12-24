import { Console, Effect } from "effect"

import { BunRuntime, BunServices } from "@effect/platform-bun"
import { acquireStartLock } from "@efftui/server/lock.ts"

const port = Number(process.argv[2])

acquireStartLock(port).pipe(
  Effect.andThen(Console.log("held")),
  Effect.andThen(Effect.never),
  Effect.scoped,
  Effect.provide(BunServices.layer),
  BunRuntime.runMain,
)
