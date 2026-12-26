import * as Array from "effect/Array"
import * as Option from "effect/Option"

import * as Details from "@efftui/ui/details.ts"
import type { Split } from "@efftui/ui/layout-budget.ts"
import type { RowWindow } from "@efftui/ui/overflow.ts"

import { cursorIndex, detailsOf, detailsRows, layoutOf, rowsOf, selectedRow, visibleRows } from "./machine.ts"
import type { TracerContext } from "./machine.ts"
import type { TracerRow } from "./rows.ts"

export type TracerPane = {
  readonly layout: Split
  readonly rows: ReadonlyArray<TracerRow>
  readonly cursor: number
  readonly window: RowWindow
  readonly now: bigint
  readonly details: Details.DetailsView
  readonly detailsTop: number
  readonly detailsCursor: Option.Option<number>
}

export const tracerPane = (context: TracerContext): TracerPane => {
  const rows = rowsOf(context)
  const shown = Array.take(Array.drop(rows, context.scrollTop), visibleRows(context))
  const details = detailsOf(context)

  return {
    layout: layoutOf(context),
    rows: shown,
    cursor: cursorIndex(context.cursor) - context.scrollTop,
    window: {
      first: context.scrollTop,
      shown: shown.length,
      total: rows.length,
      selected: Option.map(selectedRow(context, rows), () => cursorIndex(context.cursor)),
    },
    now: context.now,
    details,
    detailsTop: Details.shownOffset(context.details.top, details.full.length, detailsRows(context)),
    detailsCursor: Details.cursorLine(context.details, details.full),
  }
}
