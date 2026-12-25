import * as Function from "effect/Function"
import * as Number from "effect/Number"

import type { Viewport } from "@efftui/app/scroll.ts"
import { inside, split } from "@efftui/ui/layout-budget.ts"

const SERVER_LINE_AND_GAP_ROWS = 2

const LOG_GAP_AND_HEADING_ROWS = 2

const LOG_MIN_ENTRIES = 3

export const clientsLayout = (viewport: Viewport) => split(viewport, "clients")

export const clientListRows: {
  (clientCount: number, logLength: number): (viewport: Viewport) => number
  (viewport: Viewport, clientCount: number, logLength: number): number
} = Function.dual(3, (viewport: Viewport, clientCount: number, logLength: number): number => {
  const logRows = logLength === 0 ? 0 : LOG_GAP_AND_HEADING_ROWS + Number.min(logLength, LOG_MIN_ENTRIES)

  return Number.clamp(inside(clientsLayout(viewport).main, false).rows - SERVER_LINE_AND_GAP_ROWS - logRows, {
    minimum: 1,
    maximum: Number.max(clientCount, 1),
  })
})
