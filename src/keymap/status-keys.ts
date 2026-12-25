import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as Struct from "effect/Struct"
import * as Atom from "effect/reactivity/Atom"
import type * as AtomRegistry from "effect/reactivity/AtomRegistry"

import type { KeyEvent, Renderable } from "@opentui/core"
import type { ActiveKey, Keymap } from "@opentui/keymap"
import { formatKeySequence } from "@opentui/keymap/extras"

import { keyFormat } from "./command-keys.ts"
import * as Keybind from "./keybind.ts"

export type KeyHint = {
  readonly keys: string
  readonly label: string
}

/** A status line hint; a pinned hint stays visible when the line runs out of room. */
export type StatusHint = {
  readonly pinned: boolean
} & KeyHint

/** What the status line shows of the keymap: the keys that work now, and the keys of an unfinished sequence. */
export type StatusKeys = {
  readonly hints: ReadonlyArray<StatusHint>
  readonly pending: Option.Option<string>
}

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

type HintGroup = {
  readonly label: string
  readonly pinned: boolean
  readonly targets: ReadonlyArray<{ readonly command: HintTarget; readonly rank: number }>
}

const statusHints: ReadonlyArray<HintGroup> = Function.pipe(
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

const boundHint = (activeKeys: ReadonlyArray<ActiveKey>, hint: HintGroup): Option.Option<RankedHint> => {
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

const noKeys: StatusKeys = { hints: [], pending: Option.none() }

export const statusKeysAtom = Atom.make(noKeys).pipe(Atom.keepAlive)

const statusKeys = (keymap: Keymap<Renderable, KeyEvent>): StatusKeys => ({
  hints: keyHints(keymap.getActiveKeys()),
  pending: Option.liftPredicate(keymap.getPendingSequence(), Array.isReadonlyArrayNonEmpty).pipe(
    Option.map((pending) => formatKeySequence(pending, keyFormat)),
  ),
})

/** Keeps `statusKeysAtom` equal to the keymap's state for as long as the current scope is open. */
export const syncStatusKeys = Effect.fnUntraced(function* (
  registry: AtomRegistry.AtomRegistry,
  keymap: Keymap<Renderable, KeyEvent>,
) {
  const update = () => registry.set(statusKeysAtom, statusKeys(keymap))

  update()

  yield* Effect.acquireRelease(
    Effect.sync(() => keymap.on("state", update)),
    (stop) => Effect.sync(stop),
  )
})
