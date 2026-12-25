import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Stream from "effect/Stream"
import * as String from "effect/String"
import type * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { CommandFailed } from "./error.ts"

const text = <E>(stream: Stream.Stream<Uint8Array, E>) => stream.pipe(Stream.decodeText(), Stream.mkString)

const tail = Function.flow(String.trimEnd, String.split("\n"), Array.takeRight(20), Array.join("\n"))

/** Runs `command` to completion and returns its stdout, failing as `label` unless it exits 0. */
export const runForStdout = Effect.fnUntraced(
  function* (command: ChildProcess.Command, label: string) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(command)

    return yield* Effect.all(
      { stdout: text(handle.stdout), stderr: text(handle.stderr), exitCode: handle.exitCode },
      { concurrency: "unbounded" },
    ).pipe(
      Effect.filterOrFail(
        (finished) => finished.exitCode === 0,
        (finished) =>
          CommandFailed.make({
            command: label,
            detail: `exited with ${finished.exitCode}\n${tail(finished.stderr)}`,
          }),
      ),
      Effect.map((finished) => finished.stdout),
    )
  },
  (effect, _command, label) =>
    effect.pipe(
      Effect.scoped,
      Effect.catchTags({
        PlatformError: (cause) => Effect.fail(CommandFailed.make({ command: label, detail: cause.message, cause })),
      }),
      Effect.withSpan(`Readme.run ${label}`),
    ),
)
