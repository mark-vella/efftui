import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"

import * as Details from "@efftui/ui/details.ts"
import type { Split } from "@efftui/ui/layout-budget.ts"
import type { RowWindow } from "@efftui/ui/overflow.ts"

import { tracerRow } from "./rows.ts"
import type { TracerRow } from "./rows.ts"
import * as State from "./state.ts"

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

export const tracerPane = (state: State.TracerState): TracerPane => {
  const rows = State.rowsOf(state)
  const shown = Function.pipe(rows, Array.drop(state.scrollTop), Array.take(State.visibleRows(state)))
  const cursor = State.cursorIndex(state.cursor)
  const details = State.detailsOf(state)

  return {
    layout: State.layoutOf(state),
    rows: Array.map(shown, tracerRow),
    cursor: cursor - state.scrollTop,
    window: {
      first: state.scrollTop,
      shown: shown.length,
      total: rows.length,
      selected: Array.get(rows, cursor).pipe(Option.as(cursor)),
    },
    now: state.now,
    details,
    detailsTop: Details.shownOffset(state.details.top, details.full.length, State.detailsRows(state)),
    detailsCursor: Details.cursorLine(state.details, details.full),
  }
}
