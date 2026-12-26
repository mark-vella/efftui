import { expect } from "bun:test"
import * as Effect from "effect/Effect"
import * as Path from "effect/Path"
import * as Stream from "effect/Stream"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { BunServices } from "@effect/platform-bun"
import { testEffect } from "@efftui/testing/effect-test.ts"

const it = testEffect(BunServices.layer)

it.live(
  "a program that ends at once hands the terminal back; ctrl+c inside a handed-over program leaves the app running, and once it is back the app has its own signal listeners again and ctrl+c stops it",
  () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

      const handle = yield* spawner.spawn(
        ChildProcess.make(process.execPath, [path.resolve(import.meta.dirname, "../testing/hand-over-program.ts")], {
          detached: true,
          stdin: "ignore",
          forceKillAfter: "5 seconds",
        }),
      )

      const output = yield* handle.stdout.pipe(Stream.decodeText(), Stream.mkString)
      const exitCode = yield* handle.exitCode

      expect({ output, exitCode }).toEqual({
        output: "resumed at once\nresumed\nsignal listeners as before\n",
        exitCode: ChildProcessSpawner.ExitCode(130),
      })
    }),
)
