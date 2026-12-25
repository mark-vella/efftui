import * as Function from "effect/Function"
import * as Number from "effect/Number"

import type { Viewport } from "@efftui/app/scroll.ts"
import { inside, split } from "@efftui/ui/layout-budget.ts"

const SERVER_LINE_AND_GAP_ROWS = 2

const LOG_GAP_AND_HEADING_ROWS = 2

const LOG_MIN_ENTRIES = 3

export const clientsLayout = (viewport: Viewport) => split(viewport, "clients")

type ListCounts = { readonly clients: number; readonly logEntries: number }

export const clientListRows: {
  (counts: ListCounts): (viewport: Viewport) => number
  (viewport: Viewport, counts: ListCounts): number
} = Function.dual(2, (viewport: Viewport, counts: ListCounts): number => {
  const logRows =
    counts.logEntries === 0 ? 0 : LOG_GAP_AND_HEADING_ROWS + Number.min(counts.logEntries, LOG_MIN_ENTRIES)

  return Number.clamp(inside(clientsLayout(viewport).main, false).rows - SERVER_LINE_AND_GAP_ROWS - logRows, {
    minimum: 1,
    maximum: Number.max(counts.clients, 1),
  })
})
