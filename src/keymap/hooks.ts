import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import * as String from "effect/String"
import * as Struct from "effect/Struct"

import type { KeyEvent, Renderable } from "@opentui/core"
import { stringifyKeyStroke } from "@opentui/keymap"
import type { ActiveKey, CommandEntry, Keymap, KeyStringifyInput } from "@opentui/keymap"
import { formatCommandBindings, formatKeySequence } from "@opentui/keymap/extras"
import type { FormatKeySequenceOptions } from "@opentui/keymap/extras"
import { useActiveKeys, useKeymap, usePendingSequence } from "@opentui/keymap/react"

import * as Keybind from "./keybind.ts"

type AppKeymap = Keymap<Renderable, KeyEvent>

export type KeyHint = {
  readonly keys: string
  readonly label: string
}

/** A status line hint; a pinned hint stays visible when the line runs out of room. */
export type StatusHint = {
  readonly pinned: boolean
} & KeyHint

export type MenuEntry = {
  readonly keys: string
  readonly label: string
  readonly opensMenu: boolean
}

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

const keyFormat: FormatKeySequenceOptions = {
  tokenDisplay: (_token, part) => stringifyKeyStroke(part),
  keyNameAliases: { escape: "esc" },
}

const withMetadata = { includeMetadata: true } as const

type HintTarget = Keybind.CommandId | typeof Keybind.LEADER

const hintTargetOf = (name: keyof typeof Keybind.Definitions): HintTarget =>
  name === Keybind.LEADER ? Keybind.LEADER : Keybind.CommandMap[name]

const layersOf = (name: keyof typeof Keybind.Definitions): ReadonlyArray<Keybind.LayerName> =>
  name === Keybind.LEADER ? ["base"] : Keybind.Definitions[name].layers

const isEverywhere = (layer: Keybind.LayerName) => layer === "base" || layer === "global"

const rankOf = (layers: ReadonlyArray<Keybind.LayerName>) =>
  Array.some(layers, isEverywhere) ? Infinity : layers.length

const hintTargets = Function.pipe(
  Record.toEntries(Keybind.Definitions),
  Array.map(([name, definition]) =>
    Option.map(definition.hint, (label) => ({
      label,
      pinned: definition.pinned,
      target: { command: hintTargetOf(name), rank: rankOf(layersOf(name)) },
    })),
  ),
  Array.getSomes,
)

const statusHints = Function.pipe(
  hintTargets,
  Array.groupBy((hinted) => hinted.label),
  Record.toEntries,
  Array.map(([label, group]) => ({
    label,
    pinned: Array.some(group, (hinted) => hinted.pinned),
    targets: Array.map(group, (hinted) => hinted.target),
  })),
)

const opensTarget = (key: ActiveKey, target: HintTarget) =>
  target === Keybind.LEADER ? key.tokenName === Keybind.LEADER : key.command === target

const firstKeyFor = (activeKeys: ReadonlyArray<ActiveKey>, target: HintTarget) =>
  Array.findFirst(activeKeys, (key) => opensTarget(key, target)).pipe(
    Option.map((key) => formatKeySequence([key], keyFormat)),
  )

type RankedHint = StatusHint & { readonly rank: number }

const byRank = Order.mapInput(Number.Order, (hint: RankedHint) => (hint.pinned ? 0 : hint.rank))

const boundHint = (
  activeKeys: ReadonlyArray<ActiveKey>,
  hint: (typeof statusHints)[number],
): Option.Option<RankedHint> => {
  const bound = Function.pipe(
    hint.targets,
    Array.map((target) =>
      firstKeyFor(activeKeys, target.command).pipe(Option.map((keys) => ({ keys, rank: target.rank }))),
    ),
    Array.getSomes,
  )

  return Option.liftPredicate(bound, Array.isArrayNonEmpty).pipe(
    Option.map((all) => ({
      label: hint.label,
      pinned: hint.pinned,
      keys: Function.pipe(
        all,
        Array.map((key) => key.keys),
        Array.join("/"),
      ),
      rank: Function.pipe(
        all,
        Array.map((key) => key.rank),
        Array.min(Number.Order),
      ),
    })),
  )
}

const keyHints = (activeKeys: ReadonlyArray<ActiveKey>): ReadonlyArray<StatusHint> =>
  Function.pipe(
    statusHints,
    Array.map((hint) => boundHint(activeKeys, hint)),
    Array.getSomes,
    (hints) => Array.sort(hints, byRank),
    Array.map((hint) => Struct.omit(hint, ["rank"])),
  )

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

export const useKeyHints = () => keyHints(useActiveKeys())

export const useCommandKeys = (command: Keybind.CommandId) =>
  Array.findFirst(
    useKeymap().getCommandEntries({ visibility: "registered", namespace: Keybind.COMMAND_NAMESPACE }),
    (entry) => entry.command.name === command,
  ).pipe(Option.flatMap((entry) => Option.fromNullishOr(formatCommandBindings(entry.bindings, keyFormat))))

export const usePendingKeys = () =>
  Option.liftPredicate(usePendingSequence(), Array.isReadonlyArrayNonEmpty).pipe(
    Option.map((pending) => formatKeySequence(pending, keyFormat)),
  )

export const useWhichKeyMenu = (): Option.Option<WhichKeyMenu> => {
  const keymap = useKeymap()
  const pending = usePendingSequence()
  const activeKeys = useActiveKeys(withMetadata)

  return Option.liftPredicate(pending, Array.isReadonlyArrayNonEmpty).pipe(
    Option.map((sequence) => ({
      pendingKeys: formatKeySequence(sequence, keyFormat),
      entries: Array.map(activeKeys, (key) => menuEntry(keymap, sequence, key)),
    })),
  )
}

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

export const useHelpSections = (): ReadonlyArray<HelpSection> => {
  const keymap = useKeymap()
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
