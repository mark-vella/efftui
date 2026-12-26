import * as Array from "effect/Array"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { BunRuntime, BunServices } from "@effect/platform-bun"
import { Terminal, terminalLayer } from "@efftui/terminal/Terminal.ts"
import { createTestRenderer } from "@opentui/core/testing"

const signalListeners = Effect.sync(() =>
  Array.map(["SIGINT", "SIGQUIT"] as const, (signal) => process.listeners(signal)),
)

const program = Effect.gen(function* () {
  const { renderer } = yield* Effect.acquireRelease(
    Effect.promise(() => createTestRenderer({})),
    (setup) => Effect.sync(() => setup.renderer.destroy()),
  )

  yield* Effect.promise(() => renderer.setupTerminal())

  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  const shellPressingCtrlC = ChildProcess.make("sh", ["-c", "trap '' INT; kill -INT 0; sleep 0.3"], {
    detached: false,
    forceKillAfter: "5 seconds",
  })

  const listenersBefore = yield* signalListeners

  yield* Terminal.use((terminal) => terminal.handOver(Effect.void)).pipe(Effect.provide(terminalLayer(renderer)))
  yield* Console.log("resumed at once")

  yield* Terminal.use((terminal) => terminal.handOver(spawner.exitCode(shellPressingCtrlC))).pipe(
    Effect.provide(terminalLayer(renderer)),
  )
  yield* Console.log("resumed")

  const listenersAfter = yield* signalListeners

  yield* Console.log(
    Equal.equals(listenersAfter, listenersBefore) ? "signal listeners as before" : "signal listeners changed",
  )
  yield* Effect.sync(() => process.kill(process.pid, "SIGINT"))
  yield* Effect.sleep("3 seconds")
  yield* Console.log("still running")
})

program.pipe(Effect.scoped, Effect.provide(BunServices.layer), BunRuntime.runMain)
