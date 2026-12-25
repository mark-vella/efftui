import * as Function from "effect/Function"
import * as Number from "effect/Number"
import type * as Option from "effect/Option"

import type * as OpenTui from "@effect/ui-opentui/OpenTui"
import type { Pane } from "@efftui/app/machine.ts"
import type { Viewport } from "@efftui/app/scroll.ts"
import type { CommandKeys } from "@efftui/keymap/command-keys.ts"
import type { Theme } from "@efftui/theme/palette.ts"

import { detailsRegion } from "./details-region.ts"
import type { DetailsView } from "./details.ts"
import { paneFrame } from "./frame.ts"
import * as LayoutBudget from "./layout-budget.ts"

const statusRows = 1

/** The room below the header and above the status line, for a pane that has no size yet. */
export const terminalBody = (terminal: Viewport): Viewport => ({
  columns: terminal.columns,
  rows: Number.max(terminal.rows - LayoutBudget.headerRows - statusRows, 0),
})

/** `measured`, or the split the terminal's size leads to while the pane has no size yet. */
export const shownLayout: {
  (kind: LayoutBudget.DetailsKind, terminal: Viewport): (measured: LayoutBudget.Split) => LayoutBudget.Split
  (measured: LayoutBudget.Split, kind: LayoutBudget.DetailsKind, terminal: Viewport): LayoutBudget.Split
} = Function.dual(
  3,
  (measured: LayoutBudget.Split, kind: LayoutBudget.DetailsKind, terminal: Viewport): LayoutBudget.Split =>
    LayoutBudget.isMeasured(measured.main) ? measured : LayoutBudget.split(terminalBody(terminal), kind),
)

type SplitPane<Msg> = {
  readonly h: OpenTui.H<Msg>
  readonly theme: Theme
  readonly keys: CommandKeys
  readonly title: string
  readonly layout: LayoutBudget.Split
  readonly focus: Pane
  readonly main: ReadonlyArray<OpenTui.NoTextInput<Msg>>
  readonly details: DetailsView
  readonly detailsTop: number
  readonly detailsCursor: Option.Option<number>
}

/** A pane's `main` part and the details of what it has selected, beside or below it as `layout` says. */
export const splitPane = <Msg>(pane: SplitPane<Msg>) => {
  const { h, theme, layout, focus } = pane

  return h.box.style({ flexGrow: 1, flexDirection: layout.beside ? "row" : "column", overflow: "hidden" }).children(
    h.box
      .style({
        width: layout.main.columns,
        height: layout.main.rows,
        flexShrink: 0,
        flexDirection: "column",
        paddingX: layout.roomy ? 1 : 0,
        overflow: "hidden",
        ...paneFrame(theme, pane.title, focus === "main"),
      })
      .children(...pane.main),
    detailsRegion({
      h,
      theme,
      keys: pane.keys,
      view: pane.details,
      layout,
      focused: focus === "details",
      top: pane.detailsTop,
      cursor: pane.detailsCursor,
    }),
  )
}
