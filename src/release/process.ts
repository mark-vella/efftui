import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Stream from "effect/Stream"
import * as String from "effect/String"
import type * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { CommandFailed } from "./error.ts"

export type Output = { readonly exitCode: number; readonly stdout: string; readonly stderr: string }

const text = <E>(stream: Stream.Stream<Uint8Array, E>) => stream.pipe(Stream.decodeText(), Stream.mkString)

export const tail = (output: string) =>
  Function.pipe(output.trimEnd(), String.split("\n"), Array.takeRight(20), Array.join("\n"))

/** Runs `command` to completion and collects its exit code and output, whatever the exit code. */
export const output = Effect.fnUntraced(function* (command: ChildProcess.Command) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const handle = yield* spawner.spawn(command)

  const [stdout, stderr, exitCode] = yield* Effect.all([text(handle.stdout), text(handle.stderr), handle.exitCode], {
    concurrency: "unbounded",
  })

  const result: Output = { exitCode, stdout, stderr }

  return result
}, Effect.scoped)

/** Runs `command` to completion and returns its stdout, failing as `label` unless it exits 0. */
export const runForStdout: {
  (
    label: string,
  ): (command: ChildProcess.Command) => Effect.Effect<string, CommandFailed, ChildProcessSpawner.ChildProcessSpawner>
  (
    command: ChildProcess.Command,
    label: string,
  ): Effect.Effect<string, CommandFailed, ChildProcessSpawner.ChildProcessSpawner>
} = Function.dual(2, (command: ChildProcess.Command, label: string) =>
  output(command).pipe(
    Effect.mapError((cause) => CommandFailed.make({ command: label, detail: cause.message, cause })),
    Effect.filterOrFail(
      (result) => result.exitCode === 0,
      (result) =>
        CommandFailed.make({
          command: label,
          detail: `exited with ${result.exitCode}\n${tail(`${result.stdout}\n${result.stderr}`)}`,
        }),
    ),
    Effect.map((result) => result.stdout),
    Effect.withSpan(`Release.run ${label}`),
  ),
)
