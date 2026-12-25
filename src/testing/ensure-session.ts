import * as Array from "effect/Array"
import * as Config from "effect/Config"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Path from "effect/Path"
import * as Schema from "effect/Schema"
import * as String from "effect/String"

import { EfftuiCommand, stopSession } from "@efftui/server/ensure.ts"
import { isAlive, Pid } from "@efftui/server/record.ts"

import { environmentIn } from "./serve-process.ts"

const countedProgram = new URL("fixtures/counted-efftui.ts", import.meta.url).pathname

const decodePid = Schema.decodeUnknownOption(Schema.FiniteFromString.pipe(Schema.decodeTo(Pid)))

/**
 * A throwaway home, and a counter file listing the pid of every `efftui serve` that `EfftuiCommand` starts from it.
 * Every session started on `port` is stopped, and every counted process signalled, when the scope closes.
 */
export const ensureHome = Effect.fnUntraced(function* (port: number) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "efftui-ensure-" })
  const counter = path.join(home, "spawned")
  const temporary = yield* Config.String("TMPDIR").pipe(Config.withDefault("/tmp"))
  const serveEnvironment = yield* environmentIn(home)
  const environment = { ...serveEnvironment, TMPDIR: temporary }
  const provider = ConfigProvider.fromUnknown(environment)

  yield* fs.writeFileString(counter, "")

  const spawned = fs.readFileString(counter).pipe(
    Effect.map((text) =>
      Function.pipe(
        String.trim(text),
        String.split("\n"),
        Array.map((line) => decodePid(line)),
        Array.getSomes,
      ),
    ),
  )

  const within = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, provider),
      Effect.provideService(EfftuiCommand, [process.execPath, countedProgram, counter]),
    )

  const killIfAlive = Effect.fnUntraced(function* (pid: Pid) {
    const alive = yield* isAlive(pid)

    if (alive) {
      yield* Effect.try({ try: () => process.kill(pid, "SIGKILL"), catch: () => "gone" as const })
    }
  })

  const stopEverySession = Effect.gen(function* () {
    yield* stopSession(port)

    const pids = yield* spawned

    yield* Effect.forEach(pids, killIfAlive, { concurrency: 1, discard: true })
  })

  yield* Effect.addFinalizer(() => stopEverySession.pipe(within, Effect.ignore({ log: "Debug" })))

  return { home, environment, spawned, within }
})
