import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Schema from "effect/Schema"
import * as String from "effect/String"

import type { OmarchyCurrent } from "./OmarchyTheme.ts"
import * as Catalog from "./catalog.ts"

export type ThemeEntry = typeof ThemeEntry.Type

export const ThemeEntry = Schema.Struct({ id: Catalog.ThemeId, title: Schema.String })

const byTitle = Order.mapInput(String.Order, (entry: ThemeEntry) => String.toLowerCase(entry.title))

const builtInEntries: ReadonlyArray<ThemeEntry> = Function.pipe(
  Catalog.BuiltInThemeId.literals,
  Array.map((id) => ({ id, title: Catalog.builtInThemes[id].title })),
  (entries) => Array.sort(entries, byTitle),
)

/** Every theme the picker lists: Omarchy's current theme first when there is one, then the built-ins by title. */
export const themeEntries = (maybeOmarchy: Option.Option<OmarchyCurrent>): ReadonlyArray<ThemeEntry> =>
  Option.match(maybeOmarchy, {
    onNone: () => builtInEntries,
    onSome: (theme) => Array.prepend(builtInEntries, { id: "omarchy", title: `Omarchy (${theme.title})` }),
  })

export type Picking = typeof Picking.Type

/** An open picker: the filter typed so far and the highlighted theme, none when nothing matched the filter. */
export const Picking = Schema.Struct({ query: Schema.String, highlighted: Catalog.ThemeId.pipe(Schema.Option) })

const matching = (entries: ReadonlyArray<ThemeEntry>, query: string) => {
  const needle = String.toLowerCase(query)

  return Array.filter(entries, (entry) => String.toLowerCase(entry.title).includes(needle) || entry.id.includes(needle))
}

const rowOf = (rows: ReadonlyArray<ThemeEntry>, picking: Picking) =>
  Option.flatMap(picking.highlighted, (id) => Array.findFirstIndex(rows, (entry) => entry.id === id))

/** The picker as it opens on `selected`: no filter, with `selected` highlighted. */
export const opening = (selected: Catalog.ThemeId): Picking => ({ query: "", highlighted: Option.some(selected) })

/**
 * The picker after the filter changes to `query`: the first of `entries` it matches highlighted, or `selected` when
 * `query` is empty.
 */
export const filtering: {
  (selected: Catalog.ThemeId, query: string): (entries: ReadonlyArray<ThemeEntry>) => Picking
  (entries: ReadonlyArray<ThemeEntry>, selected: Catalog.ThemeId, query: string): Picking
} = Function.dual(3, (entries: ReadonlyArray<ThemeEntry>, selected: Catalog.ThemeId, query: string): Picking =>
  query === ""
    ? opening(selected)
    : {
        query,
        highlighted: Function.pipe(
          matching(entries, query),
          Array.head,
          Option.map((entry) => entry.id),
        ),
      },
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

  const from = rowOf(rows, picking).pipe(Option.getOrElse(() => (offset === 1 ? -1 : rows.length)))

  return Option.match(Array.get(rows, (from + offset + rows.length) % rows.length), {
    onNone: () => picking,
    onSome: (entry) => ({ ...picking, highlighted: Option.some(entry.id) }),
  })
})

export type ThemeChoice = typeof ThemeChoice.Type

/** The theme in use, and the picker while it is open. */
export const ThemeChoice = Schema.Struct({ selected: Catalog.ThemeId, picking: Picking.pipe(Schema.Option) })

export const choiceOf = (selected: Catalog.ThemeId): ThemeChoice => ({ selected, picking: Option.none() })

/** The theme to paint: the highlighted one while picking, else the one in use. */
export const shownTheme = (choice: ThemeChoice): Catalog.ThemeId =>
  choice.picking.pipe(
    Option.flatMap((active) => active.highlighted),
    Option.getOrElse(() => choice.selected),
  )

export type PickerView = {
  readonly entries: ReadonlyArray<ThemeEntry>
  readonly cursor: Option.Option<number>
  readonly selected: Catalog.ThemeId
}

/** What the picker lists of `entries` and which row it highlights. */
export const pickerView: {
  (selected: Catalog.ThemeId, picking: Picking): (entries: ReadonlyArray<ThemeEntry>) => PickerView
  (entries: ReadonlyArray<ThemeEntry>, selected: Catalog.ThemeId, picking: Picking): PickerView
} = Function.dual(3, (entries: ReadonlyArray<ThemeEntry>, selected: Catalog.ThemeId, picking: Picking): PickerView => {
  const rows = matching(entries, picking.query)

  return { entries: rows, cursor: rowOf(rows, picking), selected }
})
