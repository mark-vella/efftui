import * as Array from "effect/Array"
import type * as Cause from "effect/Cause"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Queue from "effect/Queue"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"

import { CommandFailed } from "./error.ts"

export type TerminalProcess = {
  /** Waits until the output shows `text`. */
  readonly printed: (text: string) => Effect.Effect<void>
  /** Everything printed so far, without ANSI escapes and with `\n` line ends. */
  readonly output: Effect.Effect<string>
  readonly write: (input: string) => Effect.Effect<void>
  /** Waits for the process to exit and returns its exit code. */
  readonly exitCode: Effect.Effect<number>
  /** Waits until the process and every other holder of the terminal have closed it. */
  readonly closed: Effect.Effect<void>
}

const readable = (output: string) => Bun.stripANSI(output).replaceAll("\r\n", "\n")

const stopGrace = Duration.seconds(5)

/**
 * Runs `command` in a new pseudo-terminal of 120 by 35 cells until the scope closes. Closing the scope sends SIGTERM,
 * then SIGKILL if it has not exited within 5 seconds, and closes the terminal.
 */
export const spawnInTerminal = Effect.fn("Release.spawnInTerminal")(function* (
  command: ReadonlyArray<string>,
  options: { readonly cwd: string; readonly env: Readonly<Record<string, string>> },
) {
  const chunks = yield* Queue.unbounded<Uint8Array, Cause.Done>()
  const screen = yield* SubscriptionRef.make("")

  const child = yield* Effect.acquireRelease(
    Effect.try({
      try: () =>
        Bun.spawn([...command], {
          cwd: options.cwd,
          env: options.env,
          terminal: {
            cols: 120,
            rows: 35,
            data: (_terminal, bytes) => Queue.offerUnsafe(chunks, bytes),
            exit: () => Queue.endUnsafe(chunks),
          },
        }),
      catch: (cause) => CommandFailed.make({ command: Array.join(command, " "), detail: "could not start it", cause }),
    }),
    (spawned) =>
      Effect.gen(function* () {
        spawned.kill("SIGTERM")

        yield* Effect.promise(() => spawned.exited).pipe(
          Effect.timeoutOrElse({
            duration: stopGrace,
            orElse: () => Effect.sync(() => spawned.kill("SIGKILL")),
          }),
        )

        spawned.terminal?.close()
      }),
  )

  const terminal = yield* Effect.fromNullishOr(child.terminal).pipe(Effect.orDie)

  const drain = yield* Stream.fromQueue(chunks).pipe(
    Stream.decodeText(),
    Stream.runForEach((text) => SubscriptionRef.update(screen, (shown) => shown + text)),
    Effect.forkScoped,
  )

  const process: TerminalProcess = {
    printed: (text) =>
      SubscriptionRef.changes(screen).pipe(
        Stream.filter((shown) => readable(shown).includes(text)),
        Stream.runHead,
        Effect.asVoid,
      ),
    output: SubscriptionRef.get(screen).pipe(Effect.map(readable)),
    write: (input) => Effect.sync(() => terminal.write(input)),
    exitCode: Effect.promise(() => child.exited),
    closed: Fiber.join(drain),
  }

  return process
})
