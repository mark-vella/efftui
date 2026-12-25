import * as Equal from "effect/Equal"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { scrollTopFor } from "@efftui/app/scroll.ts"
import type { Selected } from "@efftui/commands/selection.ts"
import * as Facts from "@efftui/metrics/facts.ts"
import { cursorIndex, TreeRow } from "@efftui/metrics/tree.ts"
import * as Details from "@efftui/ui/details.ts"
import { metricRows } from "@efftui/ui/layout-budget.ts"

import { treeDetails, treeDetailsRows } from "./pane.ts"

export type TreeState = typeof TreeState.Type

export const TreeState = Schema.Struct({ treeScroll: Schema.Int, details: Details.LineCursor })

export const initialState: TreeState = { treeScroll: 0, details: Details.cursorAtTop }

type FactsChange = { readonly before: Facts.MetricsFacts; readonly after: Facts.MetricsFacts }

export const factsChanged: {
  (change: FactsChange): (state: TreeState) => TreeState
  (state: TreeState, change: FactsChange): TreeState
} = Function.dual(2, (state: TreeState, change: FactsChange): TreeState => {
  const rows = Facts.rowsOf(change.after)

  return {
    treeScroll: scrollTopFor(state.treeScroll, {
      selectedIndex: cursorIndex(rows, change.after.cursor),
      rowCount: rows.length,
      viewportRows: metricRows(Facts.treeSplit(change.after)),
    }),
    details: Equal.equals(Facts.selectedKey(change.before), Facts.selectedKey(change.after))
      ? state.details
      : Details.cursorAtTop,
  }
})

export const detailsMoved: {
  (facts: Facts.MetricsFacts, by: number): (state: TreeState) => Partial<TreeState>
  (state: TreeState, facts: Facts.MetricsFacts, by: number): Partial<TreeState>
} = Function.dual(3, (state: TreeState, facts: Facts.MetricsFacts, by: number): Partial<TreeState> => ({
  details: Details.movedCursor(state.details, {
    lines: treeDetails(facts).full,
    rows: treeDetailsRows(facts),
    offset: by,
  }),
}))

const copyOfRow = TreeRow.$match({
  Metric: (metric) => ({ name: metric.view.id, text: metric.view.headline }),
  Detail: (row) => ({ name: `${row.detail.label} of ${row.metricId}`, text: row.detail.value }),
})

export const rowSelected = (facts: Facts.MetricsFacts): Option.Option<Selected> =>
  Option.map(Facts.rowAtCursor(facts), (row) => ({
    copy: Option.some(copyOfRow(row)),
    location: Result.fail(Facts.noSourceLocation),
  }))

export const detailSelected: {
  (facts: Facts.MetricsFacts): (state: TreeState) => Option.Option<Selected>
  (state: TreeState, facts: Facts.MetricsFacts): Option.Option<Selected>
} = Function.dual(2, (state: TreeState, facts: Facts.MetricsFacts): Option.Option<Selected> =>
  Option.map(Facts.rowAtCursor(facts), () => ({
    copy: Details.copyAtCursor(state.details, treeDetails(facts).full),
    location: Result.fail(Facts.noSourceLocation),
  })),
)
