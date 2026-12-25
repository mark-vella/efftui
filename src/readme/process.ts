import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import * as String from "effect/String"
import type * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { CommandFailed } from "./error.ts"

const text = <E>(stream: Stream.Stream<Uint8Array, E>) => stream.pipe(Stream.decodeText(), Stream.mkString)

const tail = (output: string) => Array.join(Array.takeRight(String.split(output.trimEnd(), "\n"), 20), "\n")

/** Runs `command` to completion and returns its stdout, failing as `label` unless it exits 0. */
export const run = Effect.fnUntraced(
  function* (command: ChildProcess.Command, label: string) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(command)

    const [stdout, stderr, exitCode] = yield* Effect.all([text(handle.stdout), text(handle.stderr), handle.exitCode], {
      concurrency: "unbounded",
    })

    if (exitCode !== 0) {
      return yield* CommandFailed.make({ command: label, detail: `exited with ${exitCode}\n${tail(stderr)}` })
    }

    return stdout
  },
  (effect, _command, label) =>
    effect.pipe(
      Effect.scoped,
      Effect.catchTag("PlatformError", (cause) =>
        Effect.fail(CommandFailed.make({ command: label, detail: cause.message, cause })),
      ),
      Effect.withSpan(`Readme.run ${label}`),
    ),
)
