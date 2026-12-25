import * as Array from "effect/Array"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as MutableHashSet from "effect/MutableHashSet"
import * as Predicate from "effect/Predicate"
import * as Subscription from "effect/ui/Subscription"

import type { CommandId } from "./keybind.ts"

type Listener = (command: CommandId) => void

/**
 * Carries each command the keymap matches to the components that listen for it, inside the key press. `EffectActor.send`
 * only queues, so a component is ahead of the machines: it has the new state before the next key of the same read.
 */
export class KeyCommands extends Context.Service<
  KeyCommands,
  {
    readonly listen: (listener: Listener) => () => void
    readonly publish: (command: CommandId) => void
  }
>()("@markvella/efftui/keymap/KeyCommands") {}

export const keyCommandsLayer = Layer.sync(KeyCommands, () => {
  const listeners = MutableHashSet.empty<Listener>()

  return KeyCommands.of({
    listen: (listener) => {
      MutableHashSet.add(listeners, listener)

      return () => {
        MutableHashSet.remove(listeners, listener)
      }
    },
    publish: (command) => Array.forEach(listeners, (listener) => listener(command)),
  })
})

/**
 * Waits for the last key of the current terminal read. The keymap matches a read's keys in one call, so the next
 * microtask comes after them all. `Effect.yieldNow` waits for a turn of the event loop, and the next read can come first.
 */
export const readEnd = Effect.promise(() => Promise.resolve())

type CommandTable<Msg> = { readonly [Id in CommandId]?: Msg | undefined }

/** Sends the message `table` holds for a command each time the keymap matches it. */
export const onCommands = <Msg>(table: CommandTable<Msg>) =>
  Subscription.direct<CommandTable<Msg>, Msg, KeyCommands>("onCommands", undefined, table, (context, controls) =>
    Context.get(context, KeyCommands).listen((command) =>
      controls.enter((latest) => {
        const message = latest[command]

        if (Predicate.isNotUndefined(message)) {
          controls.emit(message)
        }
      }),
    ),
  )
