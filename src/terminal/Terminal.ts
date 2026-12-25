import * as Array from "effect/Array"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"

import type { CliRenderer } from "@opentui/core"

import { ClipboardUnavailable } from "./error.ts"

const terminalSignals = ["SIGINT", "SIGQUIT"] as const

const ignoreSignal = () => {}

const setAsideSignalListeners = Effect.sync(() =>
  Array.map(terminalSignals, (signal) => {
    const listeners = process.listeners(signal)

    Array.forEach(listeners, (listener) => process.removeListener(signal, listener))
    process.on(signal, ignoreSignal)

    return { signal, listeners }
  }),
)

const restoreSignalListeners = (setAside: Effect.Success<typeof setAsideSignalListeners>) =>
  Effect.sync(() =>
    Array.forEach(setAside, (handled) => {
      process.removeAllListeners(handled.signal)
      Array.forEach(handled.listeners, (listener) => process.on(handled.signal, listener))
    }),
  )

/**
 * The terminal the app draws on.
 *
 * - `copy`: puts `text` on the clipboard with an OSC 52 escape written through the renderer. Over SSH this reaches the
 *   user's local clipboard when their terminal accepts OSC 52.
 * - `handOver`: stops drawing and gives the terminal to `effect`, such as an editor, then draws again once it ends.
 *   While `effect` runs, the `ctrl+c` and `ctrl+\` the terminal turns into SIGINT and SIGQUIT go to the program it runs
 *   and leave the app running.
 */
export class Terminal extends Context.Service<
  Terminal,
  {
    readonly copy: (text: string) => Effect.Effect<void, ClipboardUnavailable>
    readonly handOver: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>
  }
>()("@markvella/efftui/terminal/Terminal") {}

export const terminalLayer = (renderer: CliRenderer) =>
  Layer.succeed(
    Terminal,
    Terminal.of({
      copy: Effect.fn("Terminal.copy")(function* (text: string) {
        if (!renderer.copyToClipboardOSC52(text)) {
          return yield* ClipboardUnavailable.make({})
        }
      }),
      handOver: Effect.fn("Terminal.handOver")(<A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Effect.acquireUseRelease(
          setAsideSignalListeners,
          () =>
            Effect.acquireUseRelease(
              Effect.promise(() => renderer.suspend()),
              () => effect,
              () =>
                Effect.promise(() => renderer.resume()).pipe(
                  Effect.andThen(Effect.sync(() => renderer.requestRender())),
                ),
            ),
          restoreSignalListeners,
        ),
      ),
    }),
  )

/** Records each copied text in `copies` instead of writing it, and runs handed-over effects as they are. */
export const terminalRecordingLayer = (copies: Ref.Ref<ReadonlyArray<string>>) =>
  Layer.succeed(
    Terminal,
    Terminal.of({
      copy: Effect.fn("Terminal.copy")((text: string) => Ref.update(copies, Array.append(text))),
      handOver: Function.identity,
    }),
  )
