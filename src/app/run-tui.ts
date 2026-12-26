import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { BunRuntime } from "@effect/platform-bun"
import { RemoteSession } from "@efftui/remote/RemoteSession.ts"
import type { Terminal } from "@efftui/terminal/Terminal.ts"
import { terminalLayer } from "@efftui/terminal/Terminal.ts"
import { createCliRenderer, RendererControlState } from "@opentui/core"
import type { CliRenderer } from "@opentui/core"

import { mountApp } from "./mount.ts"
import type { AppLayer } from "./runtime.ts"

class RendererStartError extends Schema.TaggedError<RendererStartError, { readonly brand: unique symbol }>()(
  "RendererStartError",
  {
    message: Schema.String,
    cause: Schema.Defect(),
  },
) {}

class RendererCloseError extends Schema.TaggedError<RendererCloseError, { readonly brand: unique symbol }>()(
  "RendererCloseError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message() {
    return "the terminal renderer did not close"
  }
}

const closeRenderer = (renderer: CliRenderer) =>
  Effect.sync(() => renderer.destroy()).pipe(
    Effect.andThen(
      Effect.tryPromise({
        try: () => renderer.closed,
        catch: (cause) => RendererCloseError.make({ cause }),
      }),
    ),
    Effect.ignore({ log: "Debug" }),
  )

/**
 * Gives the terminal back as soon as the app has ended, while its last work may still run. While another program, such as
 * the editor, has the terminal, the renderer stays open: `Terminal.handOver` resumes it when that program ends, and dies
 * on a closed one.
 */
const restoreTerminal = (renderer: CliRenderer) =>
  Effect.suspend(() =>
    renderer.controlState === RendererControlState.EXPLICIT_SUSPENDED ? Effect.void : closeRenderer(renderer),
  )

const startRenderer = Effect.acquireRelease(
  Effect.tryPromise({
    try: () => createCliRenderer({ exitOnCtrlC: false, autoFocus: false, targetFps: 30 }),
    catch: (cause) => RendererStartError.make({ message: "failed to start the terminal renderer", cause }),
  }),
  closeRenderer,
)

/** Builds the app's services around the terminal it renders into. */
export type LayerFor<E = never> = (terminal: Layer.Layer<Terminal>) => Layer.Layer<Layer.Success<AppLayer>, E>

/** Runs the TUI in this terminal until it quits, on the services `layerFor` builds around it. */
export const tuiProgram = <E>(layerFor: LayerFor<E>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const renderer = yield* startRenderer
      const services = yield* Layer.build(layerFor(terminalLayer(renderer)))
      const app = yield* mountApp(renderer, Layer.succeedContext(services))
      const maybeRemote = Context.getOption(services, RemoteSession)

      yield* Deferred.await(app.quit).pipe(
        Effect.raceFirst(
          Option.match(maybeRemote, { onNone: () => Effect.never, onSome: (session) => session.incompatible }),
        ),
        // Before the scope closes: that waits for a debugger command that cannot be interrupted, such as an attach.
        Effect.ensuring(restoreTerminal(renderer)),
      )
    }),
  )

/** Runs the TUI in this terminal as the process's main program, on the services `layerFor` builds around it. */
export const runTui = (layerFor: LayerFor) => BunRuntime.runMain(tuiProgram(layerFor))
