import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"

import * as OperationStats from "@efftui/tracer/OperationStats.ts"
import * as Details from "@efftui/ui/details.ts"
import type { Split } from "@efftui/ui/layout-budget.ts"
import type { RowWindow } from "@efftui/ui/overflow.ts"

import * as OperationsTable from "./OperationsTable.ts"
import type { Segment } from "./OperationsTable.ts"
import * as State from "./state.ts"

export type OperationsPane = {
  readonly layout: Split
  readonly sortLabel: string
  readonly columnNotes: string
  readonly header: ReadonlyArray<Segment>
  readonly rows: ReadonlyArray<{ readonly name: string; readonly segments: ReadonlyArray<Segment> }>
  readonly cursor: number
  readonly window: RowWindow
  readonly operationCount: number
  readonly spanCount: number
  readonly details: Details.DetailsView
  readonly detailsTop: number
}

export const operationsPane = (state: State.OperationsState): OperationsPane => {
  const operations = OperationStats.operations(state.tree)
  const rows = State.rowsOf(state)
  const layout = State.layoutOf(state)
  const longest = OperationsTable.longestTotal(operations)
  const shown = Function.pipe(rows, Array.drop(state.scrollTop), Array.take(State.visibleRows(state)))
  const details = State.detailsOf(state)

  return {
    layout: State.splitOf(state),
    sortLabel: OperationsTable.sortLabel(state.sort),
    columnNotes: OperationsTable.columnNotes(operations),
    header: OperationsTable.headerRow(layout, state.sort),
    rows: Array.map(shown, (operation) => ({
      name: operation.name,
      segments: OperationsTable.tableRow(operation, layout, longest),
    })),
    cursor: State.cursorIndex(state.cursor) - state.scrollTop,
    window: {
      first: state.scrollTop,
      shown: shown.length,
      total: rows.length,
      selected: Option.map(State.selectedOperation(state), () => State.cursorIndex(state.cursor)),
    },
    operationCount: operations.length,
    spanCount: Number.sumAll(Array.map(operations, (operation) => operation.count)),
    details,
    detailsTop: Details.shownOffset(state.detailsScroll, details.full.length, State.detailsRows(state)),
  }
}
