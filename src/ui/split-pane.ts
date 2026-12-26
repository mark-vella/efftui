import * as Function from "effect/Function"
import * as Number from "effect/Number"

import type { Viewport } from "@efftui/app/scroll.ts"

import * as LayoutBudget from "./layout-budget.ts"

const statusRows = 1

/** `measured`, or the split the terminal's size leads to while the pane has no size yet. */
export const shownLayout: {
  (kind: LayoutBudget.DetailsKind, terminal: Viewport): (measured: LayoutBudget.Split) => LayoutBudget.Split
  (measured: LayoutBudget.Split, kind: LayoutBudget.DetailsKind, terminal: Viewport): LayoutBudget.Split
} = Function.dual(
  3,
  (measured: LayoutBudget.Split, kind: LayoutBudget.DetailsKind, terminal: Viewport): LayoutBudget.Split =>
    LayoutBudget.isMeasured(measured.main)
      ? measured
      : LayoutBudget.split(
          { columns: terminal.columns, rows: Number.max(terminal.rows - LayoutBudget.headerRows - statusRows, 0) },
          kind,
        ),
)
