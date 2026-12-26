import * as Effect from "effect/Effect"
import * as Path from "effect/Path"
import type * as Record from "effect/Record"
import * as Stream from "effect/Stream"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

const decodeText = <E>(output: Stream.Stream<Uint8Array, E>) => output.pipe(Stream.decodeText(), Stream.mkString)

/**
 * Runs `efftui <args>` from the sources as its own process in `cwd`, with `HOME`, `XDG_CONFIG_HOME` and
 * `XDG_STATE_HOME` all under `home` (the state directory is `home/state`), plus `environment`.
 */
export const runAgentCli = Effect.fnUntraced(function* (
  args: ReadonlyArray<string>,
  where: {
    readonly home: string
    readonly cwd: string
    readonly environment?: Record.ReadonlyRecord<string, string> | undefined
  },
) {
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const entry = path.resolve(import.meta.dirname, "..", "index.tsx")

  const handle = yield* spawner.spawn(
    ChildProcess.make(process.execPath, [entry, ...args], {
      cwd: where.cwd,
      stdin: "ignore",
      extendEnv: true,
      forceKillAfter: "5 seconds",
      env: {
        HOME: where.home,
        XDG_CONFIG_HOME: path.join(where.home, "config"),
        XDG_STATE_HOME: path.join(where.home, "state"),
        ...where.environment,
      },
    }),
  )

  const printed = yield* Effect.all(
    { stdout: decodeText(handle.stdout), stderr: decodeText(handle.stderr) },
    { concurrency: "unbounded" },
  )

  const exitCode = yield* handle.exitCode

  return { ...printed, exitCode }
})
