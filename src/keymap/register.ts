import * as Array from "effect/Array"
import * as Record from "effect/Record"

import {
  registerBackspacePopsPendingSequence,
  registerEscapeClearsPendingSequence,
  registerLeader,
} from "@opentui/keymap/addons"

import { layerConditions, registerLayerConditions } from "./KeyLayers.ts"
import type { AppKeymap } from "./KeyLayers.ts"
import { COMMAND_NAMESPACE, CommandMap, Definitions, LEADER } from "./keybind.ts"
import type { CommandId, Keybinds, LayerName } from "./keybind.ts"

const commandsIn = (layer: LayerName) =>
  Array.flatMap(Record.toEntries(CommandMap), ([name, id]) =>
    Array.contains(Definitions[name].layers, layer) ? [id] : [],
  )

const registerQuitClearsPendingSequence = (keymap: AppKeymap, keybinds: Keybinds) => {
  const quitMatchers = Array.flatMap(keybinds.get(CommandMap.app_exit), (binding) =>
    Array.match(keymap.parseKeySequence(binding.key), {
      onEmpty: () => [],
      onNonEmpty: ([first, ...rest]) =>
        Array.isReadonlyArrayEmpty(rest) ? [keymap.createKeyMatcher(first.stroke)] : [],
    }),
  )

  return keymap.intercept("key", (pressed) => {
    if (keymap.hasPendingSequence() && quitMatchers.some((matches) => matches(pressed.event))) {
      keymap.clearPendingSequence()
    }
  })
}

/** Binds the keys to their commands. `publish` gets each command as its key is pressed. */
export const registerAppKeymap = (app: {
  readonly keymap: AppKeymap
  readonly keybinds: Keybinds
  readonly publish: (command: CommandId) => void
}) => {
  const { keymap, keybinds, publish } = app

  const disposers = [
    registerLayerConditions(keymap),
    registerLeader(keymap, { trigger: keybinds.get(LEADER), name: LEADER }),
    registerEscapeClearsPendingSequence(keymap),
    registerBackspacePopsPendingSequence(keymap),
    registerQuitClearsPendingSequence(keymap, keybinds),
    keymap.registerLayer({
      commands: Record.toEntries(CommandMap).map(([name, id]) => ({
        name: id,
        title: Definitions[name].title,
        category: Definitions[name].category,
        namespace: COMMAND_NAMESPACE,
        run: () => publish(id),
      })),
    }),
    ...Record.toEntries(layerConditions).map(([layer, conditions]) =>
      keymap.registerLayer({ ...conditions, bindings: keybinds.gather(layer, commandsIn(layer)) }),
    ),
  ]

  return () => Array.forEach(Array.reverse(disposers), (dispose) => dispose())
}
