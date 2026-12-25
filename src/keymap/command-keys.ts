import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Atom from "effect/reactivity/Atom"

import type { KeyEvent, Renderable } from "@opentui/core"
import { stringifyKeyStroke } from "@opentui/keymap"
import type { Keymap } from "@opentui/keymap"
import { formatCommandBindings } from "@opentui/keymap/extras"
import type { FormatKeySequenceOptions } from "@opentui/keymap/extras"

import { COMMAND_NAMESPACE } from "./keybind.ts"

export const keyFormat: FormatKeySequenceOptions = {
  tokenDisplay: (_token, part) => stringifyKeyStroke(part),
  keyNameAliases: { escape: "esc" },
}

export type CommandKeys = Record.ReadonlyRecord<string, string>

/** The keys bound to each command id, as hints write them. A command without a key is absent. */
export const commandKeys = (keymap: Keymap<Renderable, KeyEvent>): CommandKeys =>
  Function.pipe(
    keymap.getCommandEntries({ visibility: "registered", namespace: COMMAND_NAMESPACE }),
    Array.map((entry): [string, Option.Option<string>] => [
      entry.command.name,
      Option.fromNullishOr(formatCommandBindings(entry.bindings, keyFormat)),
    ]),
    Record.fromEntries,
    Record.getSomes,
  )

const noKeys: CommandKeys = {}

export const commandKeysAtom = Atom.make(noKeys).pipe(Atom.keepAlive)
