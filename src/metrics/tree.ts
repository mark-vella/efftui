import * as Array from "effect/Array"
import * as Data from "effect/Data"
import * as Equal from "effect/Equal"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"

import type { DetailRow, MetricView } from "./metric-view.ts"

/**
 * A detail of one metric: its label, and how many earlier details of that metric share the label. Two buckets or
 * quantiles can format to the same label, so the label alone is not unique.
 */
const DetailId = Schema.Struct({ label: Schema.String, ordinal: Schema.Int })

/** A row of the metric tree: a metric, or the detail `detail` of the metric with `key`. */
export const RowId = Schema.Struct({ key: Schema.String, detail: Schema.Option(DetailId) })

export type RowId = typeof RowId.Type

/** Metrics the user expanded (`true`) or collapsed (`false`), by key; the others keep their default. */
export const Expansion = Schema.Record(Schema.String, Schema.Boolean)

export type Expansion = typeof Expansion.Type

export type TreeRow = Data.TaggedEnum<{
  Metric: { readonly view: MetricView; readonly expandable: boolean; readonly expanded: boolean }
  Detail: {
    readonly key: string
    readonly metricId: string
    readonly detail: DetailRow
    readonly ordinal: number
    readonly labelWidth: number
  }
}>

export const TreeRow = Data.taggedEnum<TreeRow>()

const expandedByDefault = (view: MetricView) => view.type === "Frequency"

const isExpanded = (expansion: Expansion, view: MetricView) =>
  Option.getOrElse(Record.get(expansion, view.key), () => expandedByDefault(view))

const detailRows = (view: MetricView) => {
  const labelWidth = Array.reduce(view.details, 0, (widest, detail) => Number.max(widest, detail.label.length))

  return Array.mapAccum(view.details, Record.empty<string, number>(), (seen, detail) => {
    const ordinal = Option.getOrElse(Record.get(seen, detail.label), () => 0)

    return [
      Record.set(seen, detail.label, ordinal + 1),
      TreeRow.Detail({ key: view.key, metricId: view.id, detail, ordinal, labelWidth }),
    ]
  })[1]
}

const metricRows = (expansion: Expansion) => (view: MetricView) => {
  const expandable = Array.isReadonlyArrayNonEmpty(view.details)
  const expanded = expandable && isExpanded(expansion, view)
  const metric = TreeRow.Metric({ view, expandable, expanded })

  return expanded ? [metric, ...detailRows(view)] : [metric]
}

/** The visible rows: every metric, each expanded one followed by its details. */
export const treeRows: {
  (expansion: Expansion): (views: ReadonlyArray<MetricView>) => ReadonlyArray<TreeRow>
  (views: ReadonlyArray<MetricView>, expansion: Expansion): ReadonlyArray<TreeRow>
} = Function.dual(2, (views: ReadonlyArray<MetricView>, expansion: Expansion): ReadonlyArray<TreeRow> =>
  Array.flatMap(views, metricRows(expansion)),
)

const rowIdOf = TreeRow.$match({
  Metric: ({ view }): RowId => ({ key: view.key, detail: Option.none() }),
  Detail: ({ key, detail, ordinal }): RowId => ({ key, detail: Option.some({ label: detail.label, ordinal }) }),
})

const indexOf = (rows: ReadonlyArray<TreeRow>, id: RowId) =>
  Array.findFirstIndex(rows, (row) => Equal.equals(rowIdOf(row), id))

/**
 * The index of the cursor's row. A detail that is no longer shown falls back to its metric, and a metric that is no
 * longer shown to the first row.
 */
export const cursorIndex: {
  (cursor: Option.Option<RowId>): (rows: ReadonlyArray<TreeRow>) => number
  (rows: ReadonlyArray<TreeRow>, cursor: Option.Option<RowId>): number
} = Function.dual(2, (rows: ReadonlyArray<TreeRow>, cursor: Option.Option<RowId>): number =>
  cursor.pipe(
    Option.flatMap((id) =>
      indexOf(rows, id).pipe(Option.orElse(() => indexOf(rows, { key: id.key, detail: Option.none() }))),
    ),
    Option.getOrElse(() => 0),
  ),
)

export const moveCursor: {
  (cursor: Option.Option<RowId>, offset: number): (rows: ReadonlyArray<TreeRow>) => Option.Option<RowId>
  (rows: ReadonlyArray<TreeRow>, cursor: Option.Option<RowId>, offset: number): Option.Option<RowId>
} = Function.dual(
  3,
  (rows: ReadonlyArray<TreeRow>, cursor: Option.Option<RowId>, offset: number): Option.Option<RowId> =>
    Array.get(rows, Number.clamp(cursorIndex(rows, cursor) + offset, { minimum: 0, maximum: rows.length - 1 })).pipe(
      Option.map(rowIdOf),
      Option.orElse(() => cursor),
    ),
)
