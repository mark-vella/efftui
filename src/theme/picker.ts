import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Schema from "effect/Schema"
import * as String from "effect/String"

import type { OmarchyCurrent } from "./OmarchyTheme.ts"
import { BuiltInThemeId, builtInThemes, ThemeId } from "./catalog.ts"

export const ThemeEntry = Schema.Struct({ id: ThemeId, title: Schema.String })

export type ThemeEntry = typeof ThemeEntry.Type

const byTitle = Order.mapInput(String.Order, (entry: ThemeEntry) => String.toLowerCase(entry.title))

const builtInEntries: ReadonlyArray<ThemeEntry> = Array.sort(
  Array.map(BuiltInThemeId.literals, (id) => ({ id, title: builtInThemes[id].title })),
  byTitle,
)

/** Every theme the picker lists: Omarchy's current theme first when there is one, then the built-ins by title. */
export const themeEntries = (omarchy: Option.Option<OmarchyCurrent>): ReadonlyArray<ThemeEntry> =>
  Option.match(omarchy, {
    onNone: () => builtInEntries,
    onSome: ({ title }) => Array.prepend(builtInEntries, { id: "omarchy", title: `Omarchy (${title})` }),
  })

/** An open picker: the filter typed so far and the highlighted theme, none when nothing matched the filter. */
export const Picking = Schema.Struct({ query: Schema.String, highlighted: Schema.Option(ThemeId) })

export type Picking = typeof Picking.Type

const matching = (entries: ReadonlyArray<ThemeEntry>, query: string) => {
  const needle = String.toLowerCase(query)

  return Array.filter(entries, (entry) => String.toLowerCase(entry.title).includes(needle) || entry.id.includes(needle))
}

const rowOf = (rows: ReadonlyArray<ThemeEntry>, picking: Picking) =>
  Option.flatMap(picking.highlighted, (id) => Array.findFirstIndex(rows, (entry) => entry.id === id))

/** The picker as it opens on `selected`: no filter, with `selected` highlighted. */
export const opening = (selected: ThemeId): Picking => ({ query: "", highlighted: Option.some(selected) })

/**
 * The picker after the filter changes to `query`: the first of `entries` it matches highlighted, or `selected` when
 * `query` is empty.
 */
export const filtering: {
  (selected: ThemeId, query: string): (entries: ReadonlyArray<ThemeEntry>) => Picking
  (entries: ReadonlyArray<ThemeEntry>, selected: ThemeId, query: string): Picking
} = Function.dual(3, (entries: ReadonlyArray<ThemeEntry>, selected: ThemeId, query: string): Picking =>
  query === ""
    ? opening(selected)
    : { query, highlighted: Option.map(Array.head(matching(entries, query)), (entry) => entry.id) },
)

/**
 * The picker with the highlight moved one row down (1) or up (-1) the `entries` that match the filter, wrapping at
 * either end. A highlighted theme no longer listed moves to the first row going down and the last going up.
 */
export const moving: {
  (entries: ReadonlyArray<ThemeEntry>, offset: 1 | -1): (picking: Picking) => Picking
  (picking: Picking, entries: ReadonlyArray<ThemeEntry>, offset: 1 | -1): Picking
} = Function.dual(3, (picking: Picking, entries: ReadonlyArray<ThemeEntry>, offset: 1 | -1): Picking => {
  const rows = matching(entries, picking.query)

  if (!Array.isReadonlyArrayNonEmpty(rows)) {
    return picking
  }

  const from = Option.getOrElse(rowOf(rows, picking), () => (offset === 1 ? -1 : rows.length))

  return Option.match(Array.get(rows, (from + offset + rows.length) % rows.length), {
    onNone: () => picking,
    onSome: (entry) => ({ ...picking, highlighted: Option.some(entry.id) }),
  })
})

/** The theme to paint: the highlighted one while picking, else `selected`. */
export const shownTheme: {
  (picking: Option.Option<Picking>): (selected: ThemeId) => ThemeId
  (selected: ThemeId, picking: Option.Option<Picking>): ThemeId
} = Function.dual(2, (selected: ThemeId, picking: Option.Option<Picking>) =>
  picking.pipe(
    Option.flatMap((active) => active.highlighted),
    Option.getOrElse(() => selected),
  ),
)

export type PickerView = {
  readonly entries: ReadonlyArray<ThemeEntry>
  readonly cursor: Option.Option<number>
  readonly selected: ThemeId
}

/** What the picker lists of `entries` and which row it highlights. */
export const pickerView: {
  (selected: ThemeId, picking: Picking): (entries: ReadonlyArray<ThemeEntry>) => PickerView
  (entries: ReadonlyArray<ThemeEntry>, selected: ThemeId, picking: Picking): PickerView
} = Function.dual(3, (entries: ReadonlyArray<ThemeEntry>, selected: ThemeId, picking: Picking): PickerView => {
  const rows = matching(entries, picking.query)

  return { entries: rows, cursor: rowOf(rows, picking), selected }
})
