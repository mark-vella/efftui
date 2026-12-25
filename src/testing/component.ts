import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as AtomRegistry from "effect/reactivity/AtomRegistry"
import * as TestHost from "effect/ui/testing/TestHost"

import { KeyCommands, keyCommandsLayer } from "@efftui/keymap/KeyCommands.ts"
import type { CommandId } from "@efftui/keymap/keybind.ts"

/** What a pane needs besides the app's services when a test mounts it with `TestHost.mount`, without a terminal. */
export const componentHost = Layer.mergeAll(TestHost.layer(), keyCommandsLayer, AtomRegistry.layer)

/** Sends commands to the mounted panes in one go, as the keymap does for keys that arrive in one read. */
export const press = (...commands: ReadonlyArray<CommandId>) =>
  KeyCommands.use((keyCommands) => Effect.sync(() => Array.forEach(commands, keyCommands.publish)))

type Mounted<Model> = { readonly model: () => Model | undefined }

export const modelOf = <Model>(root: Mounted<Model>) => Option.getOrThrow(Option.fromUndefinedOr(root.model()))

/**
 * Leaves the drain that may be running this fiber. `TestHost.settle` never returns when a drain runs it, and
 * `Effect.yieldNow` queues the fiber where the next drain finds it.
 */
const nextTurn = Effect.callback<void>((resume) => {
  setImmediate(() => resume(Effect.void))
})

/** The first Model that satisfies `reached`, once everything the panes have to do for it is done. */
export const reach: {
  <Model>(
    reached: (model: Model) => boolean,
  ): (root: Mounted<Model>) => Effect.Effect<Model, Effect.Error<typeof TestHost.settle>, TestHost.TestHost>
  <Model>(
    root: Mounted<Model>,
    reached: (model: Model) => boolean,
  ): Effect.Effect<Model, Effect.Error<typeof TestHost.settle>, TestHost.TestHost>
} = Function.dual(2, <Model>(root: Mounted<Model>, reached: (model: Model) => boolean) =>
  nextTurn.pipe(
    Effect.andThen(TestHost.settle),
    Effect.andThen(Effect.sync(() => modelOf(root))),
    Effect.repeat({ until: reached }),
  ),
)
