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
import * as Machine from "./machine.ts"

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

export const operationsPane = (context: Machine.OperationsContext): OperationsPane => {
  const operations = OperationStats.operations(context.tree)
  const rows = Machine.rowsOf(context)
  const layout = Machine.layoutOf(context)
  const longest = OperationsTable.longestTotal(operations)
  const shown = Function.pipe(rows, Array.drop(context.scrollTop), Array.take(Machine.visibleRows(context)))
  const details = Machine.detailsOf(context)

  return {
    layout: Machine.splitOf(context),
    sortLabel: OperationsTable.sortLabel(context.sort),
    columnNotes: OperationsTable.columnNotes(operations),
    header: OperationsTable.headerRow(layout, context.sort),
    rows: Array.map(shown, (operation) => ({
      name: operation.name,
      segments: OperationsTable.tableRow(operation, layout, longest),
    })),
    cursor: Machine.cursorIndex(context.cursor) - context.scrollTop,
    window: {
      first: context.scrollTop,
      shown: shown.length,
      total: rows.length,
      selected: Option.map(Machine.selectedOperation(context), () => Machine.cursorIndex(context.cursor)),
    },
    operationCount: operations.length,
    spanCount: Number.sumAll(Array.map(operations, (operation) => operation.count)),
    details,
    detailsTop: Details.shownOffset(context.detailsScroll, details.full.length, Machine.detailsRows(context)),
  }
}
