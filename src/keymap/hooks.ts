import * as Array from "effect/Array"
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

import { Category, COMMAND_NAMESPACE, CommandMap, Definitions, LEADER } from "./keybind.ts"
import type { CommandId, LayerName } from "./keybind.ts"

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
  readonly category: Category
  readonly rows: ReadonlyArray<KeyHint>
}

const CommandText = Schema.Struct({ title: Schema.String, category: Category })

const decodeCommandText = Schema.decodeUnknownOption(CommandText)

const keyFormat: FormatKeySequenceOptions = {
  tokenDisplay: (_token, part) => stringifyKeyStroke(part),
  keyNameAliases: { escape: "esc" },
}

const withMetadata = { includeMetadata: true } as const

type HintTarget = CommandId | typeof LEADER

const hintTargetOf = (name: keyof typeof Definitions): HintTarget => (name === LEADER ? LEADER : CommandMap[name])

const layersOf = (name: keyof typeof Definitions): ReadonlyArray<LayerName> =>
  name === LEADER ? ["base"] : Definitions[name].layers

const isEverywhere = (layer: LayerName) => layer === "base" || layer === "global"

const rankOf = (layers: ReadonlyArray<LayerName>) => (Array.some(layers, isEverywhere) ? Infinity : layers.length)

const hintTargets = Array.getSomes(
  Record.toEntries(Definitions).map(([name, definition]) =>
    Option.map(definition.hint, (label) => ({
      label,
      pinned: definition.pinned,
      target: { command: hintTargetOf(name), rank: rankOf(layersOf(name)) },
    })),
  ),
)

const statusHints = Record.toEntries(Array.groupBy(hintTargets, (hinted) => hinted.label)).map(([label, group]) => ({
  label,
  pinned: group.some((hinted) => hinted.pinned),
  targets: group.map((hinted) => hinted.target),
}))

const opensTarget = (key: ActiveKey, target: HintTarget) =>
  target === LEADER ? key.tokenName === LEADER : key.command === target

const firstKeyFor = (activeKeys: ReadonlyArray<ActiveKey>, target: HintTarget) =>
  Array.findFirst(activeKeys, (key) => opensTarget(key, target)).pipe(
    Option.map((key) => formatKeySequence([key], keyFormat)),
  )

type RankedHint = StatusHint & { readonly rank: number }

const byRank = Order.mapInput(Number.Order, (hint: RankedHint) => (hint.pinned ? 0 : hint.rank))

const keyHints = (activeKeys: ReadonlyArray<ActiveKey>): ReadonlyArray<StatusHint> =>
  Array.sort(
    Array.flatMap(statusHints, ({ label, pinned, targets }): ReadonlyArray<RankedHint> => {
      const bound = Array.getSomes(
        targets.map(({ command, rank }) => Option.map(firstKeyFor(activeKeys, command), (keys) => ({ keys, rank }))),
      )

      return Array.match(bound, {
        onEmpty: () => [],
        onNonEmpty: (all) => [
          {
            label,
            pinned,
            keys: Array.join(
              Array.map(all, ({ keys }) => keys),
              "/",
            ),
            rank: Array.min(
              Array.map(all, ({ rank }) => rank),
              Number.Order,
            ),
          },
        ],
      })
    }),
    byRank,
  ).map((hint) => Struct.omit(hint, ["rank"]))

const strokesOf = (parts: ReadonlyArray<KeyStringifyInput>) => parts.map((part) => stringifyKeyStroke(part))

const startsWith = (sequence: ReadonlyArray<string>, prefix: ReadonlyArray<string>) =>
  Array.makeEquivalence(String.Equivalence)(Array.take(sequence, prefix.length), prefix)

const menuCategory = (keymap: AppKeymap, prefix: ReadonlyArray<KeyStringifyInput>) =>
  Array.findFirst(keymap.getCommandEntries({ visibility: "active", namespace: COMMAND_NAMESPACE }), (entry) =>
    entry.bindings.some((binding) => startsWith(strokesOf(binding.sequence), strokesOf(prefix))),
  ).pipe(
    Option.flatMap((entry) => decodeCommandText(entry.command)),
    Option.map((text) => text.category),
  )

const menuEntry = (keymap: AppKeymap, pending: ReadonlyArray<KeyStringifyInput>, key: ActiveKey): MenuEntry => {
  const label = key.continues
    ? Option.map(menuCategory(keymap, [...pending, key]), (category) => `+${category}`)
    : Option.map(decodeCommandText(key.commandAttrs), (text) => text.title)

  return {
    keys: formatKeySequence([key], keyFormat),
    label: Option.getOrElse(label, () => key.display),
    opensMenu: key.continues,
  }
}

export const useKeyHints = () => keyHints(useActiveKeys())

export const useCommandKeys = (command: CommandId) =>
  Array.findFirst(
    useKeymap().getCommandEntries({ visibility: "registered", namespace: COMMAND_NAMESPACE }),
    (entry) => entry.command.name === command,
  ).pipe(Option.flatMap((entry) => Option.fromNullishOr(formatCommandBindings(entry.bindings, keyFormat))))

export const usePendingKeys = () =>
  Array.match(usePendingSequence(), {
    onEmpty: () => Option.none<string>(),
    onNonEmpty: (pending) => Option.some(formatKeySequence(pending, keyFormat)),
  })

export const useWhichKeyMenu = (): Option.Option<WhichKeyMenu> => {
  const keymap = useKeymap()
  const pending = usePendingSequence()
  const activeKeys = useActiveKeys(withMetadata)

  return Array.match(pending, {
    onEmpty: () => Option.none(),
    onNonEmpty: (sequence) =>
      Option.some({
        pendingKeys: formatKeySequence(sequence, keyFormat),
        entries: activeKeys.map((key) => menuEntry(keymap, sequence, key)),
      }),
  })
}

const leaderRow = (entries: ReadonlyArray<CommandEntry<Renderable, KeyEvent>>) =>
  Array.findFirst(entries, (entry) =>
    Array.findFirst(entry.bindings, (binding) =>
      Array.head(binding.sequence).pipe(Option.filter((first) => first.tokenName === LEADER)),
    ),
  ).pipe(
    Option.map((leader) => ({
      text: { title: Definitions[LEADER].title, category: Definitions[LEADER].category },
      keys: formatKeySequence([leader], keyFormat),
    })),
  )

export const useHelpSections = (): ReadonlyArray<HelpSection> => {
  const keymap = useKeymap()
  const entries = keymap.getCommandEntries({ visibility: "registered", namespace: COMMAND_NAMESPACE })

  const commandRows = Array.getSomes(
    entries.map((entry) =>
      Option.all({
        text: decodeCommandText(entry.command),
        keys: Option.fromNullishOr(formatCommandBindings(entry.bindings, keyFormat)),
      }),
    ),
  )

  const rows = Array.appendAll(commandRows, Option.toArray(leaderRow(entries)))

  return Array.flatMap(Category.literals, (category) =>
    Array.match(
      Array.filter(rows, (row) => row.text.category === category),
      {
        onEmpty: () => [],
        onNonEmpty: (inCategory) => [
          { category, rows: inCategory.map((row) => ({ keys: row.keys, label: row.text.title })) },
        ],
      },
    ),
  )
}
