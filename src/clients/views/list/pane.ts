import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"

import { clientListRows } from "./layout.ts"
import type { ClientsState } from "./state.ts"

export const clientWindow = (state: ClientsState) => {
  const rows = Option.match(state.viewport, {
    onNone: () => state.clients.length,
    onSome: (viewport) => clientListRows(viewport, { clients: state.clients.length, logEntries: state.log.length }),
  })

  return {
    clients: Function.pipe(state.clients, Array.drop(state.listScroll), Array.take(rows)),
    cursor: state.cursor - state.listScroll,
  }
}

export const shownLog = (state: ClientsState) =>
  Option.match(state.logRows, {
    onNone: () => state.log,
    onSome: (rows) => Array.take(state.log, Number.max(rows - 1, 0)),
  })
