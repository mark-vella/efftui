import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as String from "effect/String"
import * as Atom from "effect/reactivity/Atom"
import type * as AtomRegistry from "effect/reactivity/AtomRegistry"

import type { KeyEvent, Renderable } from "@opentui/core"
import { stringifyKeyStroke } from "@opentui/keymap"
import type { ActiveKey, CommandEntry, Keymap, KeyStringifyInput } from "@opentui/keymap"
import { formatCommandBindings, formatKeySequence } from "@opentui/keymap/extras"

import { keyFormat } from "./command-keys.ts"
import * as Keybind from "./keybind.ts"
import type { KeyHint } from "./status-keys.ts"

type AppKeymap = Keymap<Renderable, KeyEvent>

export type MenuEntry = {
  readonly keys: string
  readonly label: string
  readonly opensMenu: boolean
}

/** The keys that continue an unfinished sequence. */
export type WhichKeyMenu = {
  readonly pendingKeys: string
  readonly entries: ReadonlyArray<MenuEntry>
}

export type HelpSection = {
  readonly category: Keybind.Category
  readonly rows: ReadonlyArray<KeyHint>
}

const CommandText = Schema.Struct({ title: Schema.String, category: Keybind.Category })

const decodeCommandText = Schema.decodeUnknownOption(CommandText)

const strokesOf = (parts: ReadonlyArray<KeyStringifyInput>) => Array.map(parts, (part) => stringifyKeyStroke(part))

const sameStrokes = Array.makeEquivalence(String.Equivalence)

const startsWith = (sequence: ReadonlyArray<string>, prefix: ReadonlyArray<string>) =>
  sameStrokes(Array.take(sequence, prefix.length), prefix)

const menuCategory = (keymap: AppKeymap, prefix: ReadonlyArray<KeyStringifyInput>) =>
  Array.findFirst(keymap.getCommandEntries({ visibility: "active", namespace: Keybind.COMMAND_NAMESPACE }), (entry) =>
    Array.some(entry.bindings, (binding) => startsWith(strokesOf(binding.sequence), strokesOf(prefix))),
  ).pipe(
    Option.flatMap((entry) => decodeCommandText(entry.command)),
    Option.map((text) => text.category),
  )

const menuEntry = (keymap: AppKeymap, pending: ReadonlyArray<KeyStringifyInput>, key: ActiveKey): MenuEntry => {
  const maybeLabel = key.continues
    ? Option.map(menuCategory(keymap, [...pending, key]), (category) => `+${category}`)
    : Option.map(decodeCommandText(key.commandAttrs), (text) => text.title)

  return {
    keys: formatKeySequence([key], keyFormat),
    label: Option.getOrElse(maybeLabel, () => key.display),
    opensMenu: key.continues,
  }
}

const whichKeyMenu = (keymap: AppKeymap): Option.Option<WhichKeyMenu> =>
  Option.liftPredicate(keymap.getPendingSequence(), Array.isReadonlyArrayNonEmpty).pipe(
    Option.map((pending) => ({
      pendingKeys: formatKeySequence(pending, keyFormat),
      entries: Array.map(keymap.getActiveKeys({ includeMetadata: true }), (key) => menuEntry(keymap, pending, key)),
    })),
  )

const noMenu: Option.Option<WhichKeyMenu> = Option.none()

export const whichKeyAtom = Atom.make(noMenu).pipe(Atom.keepAlive)

/** Keeps `whichKeyAtom` equal to the keymap's unfinished sequence for as long as the current scope is open. */
export const syncWhichKey = Effect.fnUntraced(function* (registry: AtomRegistry.AtomRegistry, keymap: AppKeymap) {
  yield* Effect.acquireRelease(
    Effect.sync(() => keymap.on("state", () => registry.set(whichKeyAtom, whichKeyMenu(keymap)))),
    (stop) => Effect.sync(stop),
  )
})

const leaderRow = (entries: ReadonlyArray<CommandEntry<Renderable, KeyEvent>>) =>
  Array.findFirst(entries, (entry) =>
    Array.findFirst(entry.bindings, (binding) =>
      Array.head(binding.sequence).pipe(Option.filter((first) => first.tokenName === Keybind.LEADER)),
    ),
  ).pipe(
    Option.map((leader) => ({
      text: {
        title: Keybind.Definitions[Keybind.LEADER].title,
        category: Keybind.Definitions[Keybind.LEADER].category,
      },
      keys: formatKeySequence([leader], keyFormat),
    })),
  )

/** Every command that has a key, with its keys, grouped by category. */
export const helpSections = (keymap: AppKeymap): ReadonlyArray<HelpSection> => {
  const entries = keymap.getCommandEntries({ visibility: "registered", namespace: Keybind.COMMAND_NAMESPACE })

  const commandRows = Function.pipe(
    entries,
    Array.map((entry) =>
      Option.all({
        text: decodeCommandText(entry.command),
        keys: Option.fromNullishOr(formatCommandBindings(entry.bindings, keyFormat)),
      }),
    ),
    Array.getSomes,
  )

  const rows = Array.appendAll(commandRows, Option.toArray(leaderRow(entries)))

  const sections = Array.map(Keybind.Category.literals, (category) => ({
    category,
    rows: Function.pipe(
      rows,
      Array.filter((row) => row.text.category === category),
      Array.map((row) => ({ keys: row.keys, label: row.text.title })),
    ),
  }))

  return Array.filter(sections, (section) => Array.isReadonlyArrayNonEmpty(section.rows))
}

const noSections: ReadonlyArray<HelpSection> = []

export const helpSectionsAtom = Atom.make(noSections).pipe(Atom.keepAlive)
