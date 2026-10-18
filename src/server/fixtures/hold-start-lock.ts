import { BunRuntime, BunServices } from "@effect/platform-bun"
import { Console, Effect } from "effect"

import { acquireStartLock } from "@efftui/server/lock.ts"

const port = Number(process.argv[2])

const program = acquireStartLock(port).pipe(
  Effect.andThen(Console.log("held")),
  Effect.andThen(Effect.never),
  Effect.scoped,
  Effect.provide(BunServices.layer)
)

BunRuntime.runMain(program)
