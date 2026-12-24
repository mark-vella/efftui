import { Array, Effect, Stream, String } from "effect"
import { ChildProcessSpawner } from "effect/process"
import type { ChildProcess } from "effect/process"

import { CommandFailed } from "./error.ts"

const text = <E>(stream: Stream.Stream<Uint8Array, E>) => stream.pipe(Stream.decodeText(), Stream.mkString)

const tail = (output: string) => Array.join(Array.takeRight(String.split(output.trimEnd(), "\n"), 20), "\n")

/** Runs `command` to completion and returns its stdout, failing as `label` unless it exits 0. */
export const run = (command: ChildProcess.Command, label: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(command)

    const [stdout, stderr, exitCode] = yield* Effect.all([text(handle.stdout), text(handle.stderr), handle.exitCode], {
      concurrency: "unbounded",
    })

    if (exitCode !== 0) {
      return yield* new CommandFailed({ command: label, detail: `exited with ${exitCode}\n${tail(stderr)}` })
    }

    return stdout
  }).pipe(
    Effect.scoped,
    Effect.catchTag("PlatformError", (cause) =>
      Effect.fail(new CommandFailed({ command: label, detail: cause.message, cause })),
    ),
    Effect.withSpan(`Readme.run ${label}`),
  )
