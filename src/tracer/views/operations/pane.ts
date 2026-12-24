import * as Array from "effect/Array"
import * as Number from "effect/Number"
import * as Option from "effect/Option"

import * as OperationStats from "@efftui/tracer/OperationStats.ts"
import * as Details from "@efftui/ui/details.ts"
import type { Split } from "@efftui/ui/layout-budget.ts"
import type { RowWindow } from "@efftui/ui/overflow.ts"

import * as OperationsTable from "./OperationsTable.ts"
import type { Segment } from "./OperationsTable.ts"
import {
  cursorIndex,
  detailsOf,
  detailsRows,
  layoutOf,
  rowsOf,
  selectedOperation,
  splitOf,
  visibleRows,
} from "./machine.ts"
import type { OperationsContext } from "./machine.ts"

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

export const operationsPane = (context: OperationsContext): OperationsPane => {
  const operations = OperationStats.operations(context.tree)
  const rows = rowsOf(context)
  const layout = layoutOf(context)
  const longest = OperationsTable.longestTotal(operations)
  const shown = Array.take(Array.drop(rows, context.scrollTop), visibleRows(context))
  const details = detailsOf(context)

  return {
    layout: splitOf(context),
    sortLabel: OperationsTable.sortLabel(context.sort),
    columnNotes: OperationsTable.columnNotes(operations),
    header: OperationsTable.headerRow(layout, context.sort),
    rows: Array.map(shown, (operation) => ({
      name: operation.name,
      segments: OperationsTable.tableRow(operation, layout, longest),
    })),
    cursor: cursorIndex(context.cursor) - context.scrollTop,
    window: {
      first: context.scrollTop,
      shown: shown.length,
      total: rows.length,
      selected: Option.map(selectedOperation(context), () => cursorIndex(context.cursor)),
    },
    operationCount: operations.length,
    spanCount: Number.sumAll(Array.map(operations, (operation) => operation.count)),
    details,
    detailsTop: Details.shownOffset(context.detailsScroll, details.full.length, detailsRows(context)),
  }
}
