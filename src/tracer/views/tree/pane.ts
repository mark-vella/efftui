import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"

import * as Details from "@efftui/ui/details.ts"
import type { Split } from "@efftui/ui/layout-budget.ts"
import type { RowWindow } from "@efftui/ui/overflow.ts"

import * as Machine from "./machine.ts"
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

export const tracerPane = (context: Machine.TracerContext): TracerPane => {
  const rows = Machine.rowsOf(context)
  const shown = Function.pipe(rows, Array.drop(context.scrollTop), Array.take(Machine.visibleRows(context)))
  const details = Machine.detailsOf(context)

  return {
    layout: Machine.layoutOf(context),
    rows: shown,
    cursor: Machine.cursorIndex(context.cursor) - context.scrollTop,
    window: {
      first: context.scrollTop,
      shown: shown.length,
      total: rows.length,
      selected: Option.map(Machine.selectedRow(context), () => Machine.cursorIndex(context.cursor)),
    },
    now: context.now,
    details,
    detailsTop: Details.shownOffset(context.details.top, details.full.length, Machine.detailsRows(context)),
    detailsCursor: Details.cursorLine(context.details, details.full),
  }
}
