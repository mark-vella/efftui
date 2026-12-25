import * as Array from "effect/Array"
import * as Record from "effect/Record"

import {
  registerBackspacePopsPendingSequence,
  registerEscapeClearsPendingSequence,
  registerLeader,
} from "@opentui/keymap/addons"

import * as KeyLayers from "./KeyLayers.ts"
import * as Keybind from "./keybind.ts"

const commandsIn = (layer: Keybind.LayerName) =>
  Array.flatMap(Record.toEntries(Keybind.CommandMap), ([name, id]) =>
    Array.contains(Keybind.Definitions[name].layers, layer) ? [id] : [],
  )

const registerQuitClearsPendingSequence = (keymap: KeyLayers.AppKeymap, keybinds: Keybind.Keybinds) => {
  const quitMatchers = Array.flatMap(keybinds.get(Keybind.CommandMap.app_exit), (binding) =>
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
      commands: Record.toEntries(Keybind.CommandMap).map(([name, id]) => ({
        name: id,
        title: Keybind.Definitions[name].title,
        category: Keybind.Definitions[name].category,
        namespace: Keybind.COMMAND_NAMESPACE,
        run: () => publish(id),
      })),
    }),
    ...Record.toEntries(KeyLayers.layerConditions).map(([layer, conditions]) =>
      keymap.registerLayer({ ...conditions, bindings: keybinds.gather(layer, commandsIn(layer)) }),
    ),
  ]

  return () => Array.forEach(Array.reverse(disposers), (dispose) => dispose())
}
