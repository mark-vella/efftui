import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Record from "effect/Record"

import {
  registerBackspacePopsPendingSequence,
  registerEscapeClearsPendingSequence,
  registerLeader,
} from "@opentui/keymap/addons"

import * as KeyLayers from "./KeyLayers.ts"
import * as Keybind from "./keybind.ts"

const commandsIn = (layer: Keybind.LayerName) =>
  Function.pipe(
    Record.toEntries(Keybind.CommandMap),
    Array.filter(([name]) => Array.contains(Keybind.Definitions[name].layers, layer)),
    Array.map(([, id]) => id),
  )

const registerQuitClearsPendingSequence = (keymap: KeyLayers.AppKeymap, keybinds: Keybind.Keybinds) => {
  const quitMatchers = Function.pipe(
    keybinds.get(Keybind.CommandMap.app_exit),
    Array.map((binding) => keymap.parseKeySequence(binding.key)),
    Array.filter((sequence) => sequence.length === 1),
    Array.flatten,
    Array.map((only) => keymap.createKeyMatcher(only.stroke)),
  )

  return keymap.intercept("key", (pressed) => {
    if (keymap.hasPendingSequence() && Array.some(quitMatchers, (matches) => matches(pressed.event))) {
      keymap.clearPendingSequence()
    }
  })
}

/** Binds the keys to their commands. `publish` gets each command as its key is pressed. */
export const registerAppKeymap = (app: {
  readonly keymap: KeyLayers.AppKeymap
  readonly keybinds: Keybind.Keybinds
  readonly publish: (command: Keybind.CommandId) => void
}) => {
  const { keymap, keybinds, publish } = app

  const disposers = [
    KeyLayers.registerLayerConditions(keymap),
    registerLeader(keymap, { trigger: keybinds.get(Keybind.LEADER), name: Keybind.LEADER }),
    registerEscapeClearsPendingSequence(keymap),
    registerBackspacePopsPendingSequence(keymap),
    registerQuitClearsPendingSequence(keymap, keybinds),
    keymap.registerLayer({
      commands: Array.map(Record.toEntries(Keybind.CommandMap), ([name, id]) => ({
        name: id,
        title: Keybind.Definitions[name].title,
        category: Keybind.Definitions[name].category,
        namespace: Keybind.COMMAND_NAMESPACE,
        run: () => publish(id),
      })),
    }),
    ...Array.map(Record.toEntries(KeyLayers.layerConditions), ([layer, conditions]) =>
      keymap.registerLayer({ ...conditions, bindings: keybinds.gather(layer, commandsIn(layer)) }),
    ),
  ]

  return () => Array.forEach(Array.reverse(disposers), (dispose) => dispose())
}
