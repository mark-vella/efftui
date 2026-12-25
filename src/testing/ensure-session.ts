import * as Array from "effect/Array"
import * as Config from "effect/Config"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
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
  const environment = { ...(yield* environmentIn(home)), TMPDIR: temporary }
  const provider = ConfigProvider.fromUnknown(environment)

  yield* fs.writeFileString(counter, "")

  const spawned = fs
    .readFileString(counter)
    .pipe(Effect.map((text) => Array.getSomes(Array.map(String.split(text.trim(), "\n"), (line) => decodePid(line)))))

  yield* Effect.addFinalizer(() =>
    stopSession(port).pipe(
      Effect.andThen(spawned),
      Effect.flatMap((pids) =>
        Effect.forEach(
          pids,
          (pid) =>
            isAlive(pid).pipe(
              Effect.flatMap((alive) =>
                alive
                  ? Effect.try({ try: () => process.kill(pid, "SIGKILL"), catch: () => "gone" as const })
                  : Effect.void,
              ),
            ),
          { concurrency: 1 },
        ),
      ),
      Effect.provideService(ConfigProvider.ConfigProvider, provider),
      Effect.provideService(EfftuiCommand, [process.execPath, countedProgram, counter]),
      Effect.ignore,
    ),
  )

  const within = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, provider),
      Effect.provideService(EfftuiCommand, [process.execPath, countedProgram, counter]),
    )

  return { home, environment, spawned, within }
})
