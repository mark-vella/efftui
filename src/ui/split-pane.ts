import * as Function from "effect/Function"
import * as Number from "effect/Number"

import type { Viewport } from "@efftui/app/scroll.ts"

import { headerRows, isMeasured, split } from "./layout-budget.ts"
import type { DetailsKind, Split } from "./layout-budget.ts"

const statusRows = 1

/** `measured`, or the split the terminal's size leads to while the pane has no size yet. */
export const shownLayout: {
  (kind: DetailsKind, terminal: Viewport): (measured: Split) => Split
  (measured: Split, kind: DetailsKind, terminal: Viewport): Split
} = Function.dual(3, (measured: Split, kind: DetailsKind, terminal: Viewport): Split =>
  isMeasured(measured.main)
    ? measured
    : split({ columns: terminal.columns, rows: Number.max(terminal.rows - headerRows - statusRows, 0) }, kind),
)
