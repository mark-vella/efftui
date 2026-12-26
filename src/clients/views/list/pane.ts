import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"

import { clientListRows } from "./layout.ts"
import type { ClientsContext } from "./machine.ts"

export const clientWindow = (context: ClientsContext) => {
  const rows = Option.match(context.viewport, {
    onNone: () => context.clients.length,
    onSome: (viewport) => clientListRows(viewport, context.clients.length, context.log.length),
  })

  return {
    clients: Function.pipe(context.clients, Array.drop(context.listScroll), Array.take(rows)),
    cursor: context.cursor - context.listScroll,
  }
}

export const shownLog = (context: ClientsContext) =>
  Option.match(context.logRows, {
    onNone: () => context.log,
    onSome: (rows) => Array.take(context.log, Number.max(rows - 1, 0)),
  })
