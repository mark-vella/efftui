import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"

import * as OperationStats from "@efftui/tracer/OperationStats.ts"
import * as Details from "@efftui/ui/details.ts"
import type { Split } from "@efftui/ui/layout-budget.ts"
import type { RowWindow } from "@efftui/ui/overflow.ts"

import * as OperationsTable from "./OperationsTable.ts"
import * as State from "./state.ts"

export type OperationsPane = {
  readonly layout: Split
  readonly sortLabel: string
  readonly columnNotes: string
  readonly header: ReadonlyArray<OperationsTable.Segment>
  readonly rows: ReadonlyArray<OperationStats.Operation>
  readonly columns: OperationsTable.TableLayout
  readonly longestTotal: number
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
  const columns = State.layoutOf(state)
  const shown = Function.pipe(rows, Array.drop(state.scrollTop), Array.take(State.visibleRows(state)))
  const details = State.detailsOf(state)

  return {
    layout: State.splitOf(state),
    sortLabel: OperationsTable.sortLabel(state.sort),
    columnNotes: OperationsTable.columnNotes(operations),
    header: OperationsTable.headerRow(columns, state.sort),
    rows: shown,
    columns,
    longestTotal: OperationsTable.longestTotal(operations),
    cursor: State.cursorIndex(state.cursor) - state.scrollTop,
    window: {
      first: state.scrollTop,
      shown: shown.length,
      total: rows.length,
      selected: Option.map(State.selectedOperation(state), () => State.cursorIndex(state.cursor)),
    },
    operationCount: operations.length,
    spanCount: OperationsTable.spanCount(operations),
    details,
    detailsTop: Details.shownOffset(state.detailsScroll, details.full.length, State.detailsRows(state)),
  }
}
