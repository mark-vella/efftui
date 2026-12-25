import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"

import { ruler } from "@efftui/tracer/Ruler.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { TraceScope } from "@efftui/tracer/TraceScope.ts"
import type * as ViewWindow from "@efftui/tracer/ViewWindow.ts"
import * as Bars from "@efftui/tracer/bars.ts"
import * as SpanText from "@efftui/tracer/span-text.ts"
import * as Details from "@efftui/ui/details.ts"
import * as DisplayText from "@efftui/ui/display-text.ts"
import * as LayoutBudget from "@efftui/ui/layout-budget.ts"
import type { RowWindow } from "@efftui/ui/overflow.ts"

import * as TimelineLayout from "./TimelineLayout.ts"
import type { BarTone, TimelineRow } from "./TimelineLayout.ts"
import * as State from "./state.ts"

export const durationCells = 10

export const outcomeCells = 10

export type Columns = {
  readonly name: number
  readonly chart: Bars.Cells
}

export type PaneRow = {
  readonly spanId: string
  readonly name: DisplayText.DisplayText
  readonly duration: string
  readonly outcome: SpanText.Outcome
  readonly tone: BarTone
  readonly runs: ReadonlyArray<Bars.BarRun>
  readonly isSelected: boolean
}

export type Summary = {
  readonly full: string
  readonly compact: string
  readonly essential: string
}

export type TimelinePane = {
  readonly layout: LayoutBudget.Split
  readonly title: string
  readonly summary: Summary
  readonly summaryColumns: number
  readonly scopeAction: string
  readonly columns: Columns
  readonly ruler: string
  readonly rows: ReadonlyArray<PaneRow>
  readonly window: RowWindow
  readonly storeIsEmpty: boolean
  readonly details: Details.DetailsView
  readonly detailsTop: number
  readonly detailsCursor: Option.Option<number>
}

const chartShare = 0.38

const fewestChartCells = 16

const fixedCells = durationCells + outcomeCells

export const columnsFor = (inner: number): Columns => {
  const chart = Number.max(
    Math.floor(inner * chartShare),
    Number.min(fewestChartCells, Number.max(inner - fixedCells, 0)),
  )

  return { name: Number.max(inner - fixedCells - chart, 0), chart: Bars.cells(chart) }
}

const expansionOf = (row: TimelineRow): SpanText.Expansion => {
  if (!row.hasChildren) {
    return "leaf"
  }

  return row.isExpanded ? "expanded" : "collapsed"
}

const markers: Record<SpanText.Expansion, string> = { collapsed: "▸", expanded: "▾", leaf: "·" }

const paneRow = (row: TimelineRow, chart: Bars.Cells, now: bigint): PaneRow => ({
  spanId: row.spanId,
  name: DisplayText.displayText(`${"  ".repeat(row.depth)}${markers[expansionOf(row)]} ${row.label}`),
  duration: SpanText.durationText(row.status, now),
  outcome: SpanText.outcomeOf(row.status),
  tone: row.tone,
  runs: Option.match(row.bar, {
    onNone: (): ReadonlyArray<Bars.BarRun> => [{ text: " ".repeat(chart), fg: "row", bg: "row" }],
    onSome: (bar) => Bars.paint(bar, chart),
  }),
  isSelected: row.isSelected,
})

const rootOf = (state: State.TimelineState) =>
  TraceScope.match(state.scope, {
    AllTraces: () => Option.none<SpanTree.SpanNode>(),
    Trace: (trace) => SpanTree.find(state.tree, trace.rootId),
  })

const traceIdOf = (node: SpanTree.SpanNode) => SpanTree.snapshotOf(node.source).traceId

const titleOf = (state: State.TimelineState, columns: number) =>
  DisplayText.endEllipsis(
    Option.match(rootOf(state), {
      onNone: () => "Waterfall · all traces",
      onSome: (root) => `Waterfall · ${SpanTree.label(root)} · ${traceIdOf(root)}`,
    }),
    Number.max(columns - 6, 0),
  )

const offsetText = (nanos: bigint) => (nanos === 0n ? "0" : SpanText.shortDuration(globalThis.Number(nanos)))

type Form = "full" | "compact"

const windowText = (state: State.TimelineState, form: Form) =>
  Option.map(state.framing, (framing) => {
    const origin = State.originOf(state, framing.bounds)
    const zoomed = framing.window.start !== framing.bounds.start || framing.window.end !== framing.bounds.end

    const range = (shown: ViewWindow.TimeWindow) =>
      `${offsetText(shown.start - origin.at)}–${offsetText(shown.end - origin.at)}`

    if (!zoomed) {
      return range(framing.bounds)
    }

    return form === "full"
      ? `${range(framing.window)} of ${range(framing.bounds)} · zoomed`
      : `zoomed ${range(framing.window)} of ${range(framing.bounds)}`
  })

const traceNumber = (tree: SpanTree.SpanTree, rootId: string) =>
  Function.pipe(
    tree.roots,
    Array.findFirstIndex((id) => id === rootId),
    Option.getOrElse(() => 0),
  ) + 1

const scopeText = (state: State.TimelineState, form: Form) =>
  TraceScope.match(state.scope, {
    AllTraces: () => [
      DisplayText.plural(state.tree.roots.length, "trace"),
      DisplayText.plural(SpanTree.spanCounts(state.tree).reported, "span"),
    ],
    Trace: (trace) => [
      form === "full"
        ? `trace ${traceNumber(state.tree, trace.rootId)} of ${state.tree.roots.length}`
        : `trace ${traceNumber(state.tree, trace.rootId)}/${state.tree.roots.length}`,
      DisplayText.plural(SpanTree.traceSpanCounts(state.tree, trace.rootId).reported, "span"),
    ],
  })

const followText = (state: State.TimelineState, form: Form) => {
  if (state.following) {
    return "following"
  }

  return form === "full" ? "not following" : "follow off"
}

const summaryText = (state: State.TimelineState, form: Form, withScope: boolean) =>
  Array.join(
    [...(withScope ? scopeText(state, form) : []), ...Option.toArray(windowText(state, form)), followText(state, form)],
    " · ",
  )

const isZoomed = (state: State.TimelineState) =>
  Option.exists(
    state.framing,
    (framing) => framing.window.start !== framing.bounds.start || framing.window.end !== framing.bounds.end,
  )

const summaryOf = (state: State.TimelineState): Summary => ({
  full: summaryText(state, "full", true),
  compact: summaryText(state, "compact", true),
  essential: summaryText(state, "compact", !isZoomed(state)),
})

export type FittedSummary = {
  readonly text: string
  readonly withHint: boolean
}

export const fitSummary: {
  (maybeHint: Option.Option<string>, columns: number): (summary: Summary) => FittedSummary
  (summary: Summary, maybeHint: Option.Option<string>, columns: number): FittedSummary
} = Function.dual(3, (summary: Summary, maybeHint: Option.Option<string>, columns: number): FittedSummary => {
  const candidates: Array.NonEmptyReadonlyArray<FittedSummary> = [
    { text: summary.full, withHint: Option.isSome(maybeHint) },
    { text: summary.compact, withHint: Option.isSome(maybeHint) },
    { text: summary.compact, withHint: false },
    { text: summary.essential, withHint: false },
  ]

  const width = (fitted: FittedSummary) =>
    DisplayText.cellWidth(fitted.withHint ? `${fitted.text} · ${Option.getOrElse(maybeHint, () => "")}` : fitted.text)

  return Function.pipe(
    candidates,
    Array.findFirst((candidate) => width(candidate) <= columns),
    Option.getOrElse(() => Array.lastNonEmpty(candidates)),
  )
})

const scopeActionOf = (state: State.TimelineState) =>
  TraceScope.match(state.scope, { AllTraces: () => "one trace", Trace: () => "all traces" })

export const timelinePane = (state: State.TimelineState): TimelinePane => {
  const layout = State.layoutOf(state)
  const columns = columnsFor(LayoutBudget.inside(layout.main, layout.roomy).columns)
  const order = TimelineLayout.rowOrder(state.tree, state.scope, state.expanded)
  const details = State.detailsOf(state)

  const rows = Option.match(state.framing, {
    onNone: () => [],
    onSome: (framing) =>
      Array.map(
        TimelineLayout.rows(
          {
            tree: state.tree,
            scope: state.scope,
            expanded: state.expanded,
            selected: Option.map(state.selection, (selection) => selection.spanId),
            bounds: framing.bounds,
            window: framing.window,
            width: columns.chart,
            now: state.now,
          },
          { start: state.scrollTop, count: LayoutBudget.tableRows(layout) },
        ),
        (row) => paneRow(row, columns.chart, state.now),
      ),
  })

  return {
    layout,
    title: titleOf(state, layout.main.columns),
    summary: summaryOf(state),
    summaryColumns: LayoutBudget.inside(layout.main, layout.roomy).columns,
    scopeAction: scopeActionOf(state),
    columns,
    ruler: Option.match(state.framing, {
      onNone: () => " ".repeat(columns.chart),
      onSome: (framing) => ruler(framing.window, columns.chart, State.originOf(state, framing.bounds).at),
    }),
    rows,
    window: {
      first: state.scrollTop,
      shown: rows.length,
      total: order.length,
      selected: Option.map(state.selection, (selection) => selection.index),
    },
    storeIsEmpty: Array.isReadonlyArrayEmpty(state.tree.roots),
    details,
    detailsTop: Details.shownOffset(state.details.top, details.full.length, State.detailsRows(state)),
    detailsCursor: Details.cursorLine(state.details, details.full),
  }
}
