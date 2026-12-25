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
import * as Machine from "./machine.ts"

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

const rootOf = (context: Machine.TimelineContext) =>
  TraceScope.match(context.scope, {
    AllTraces: () => Option.none<SpanTree.SpanNode>(),
    Trace: (trace) => SpanTree.find(context.tree, trace.rootId),
  })

const traceIdOf = (node: SpanTree.SpanNode) => SpanTree.snapshotOf(node.source).traceId

const titleOf = (context: Machine.TimelineContext, columns: number) =>
  DisplayText.endEllipsis(
    Option.match(rootOf(context), {
      onNone: () => "Waterfall · all traces",
      onSome: (root) => `Waterfall · ${SpanTree.label(root)} · ${traceIdOf(root)}`,
    }),
    Number.max(columns - 6, 0),
  )

const offsetText = (nanos: bigint) => (nanos === 0n ? "0" : SpanText.shortDuration(globalThis.Number(nanos)))

type Form = "full" | "compact"

const windowText = (context: Machine.TimelineContext, form: Form) =>
  Option.map(context.framing, (framing) => {
    const origin = Machine.originOf(context, framing.bounds)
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

const scopeText = (context: Machine.TimelineContext, form: Form) =>
  TraceScope.match(context.scope, {
    AllTraces: () => [
      DisplayText.plural(context.tree.roots.length, "trace"),
      DisplayText.plural(SpanTree.spanCounts(context.tree).reported, "span"),
    ],
    Trace: (trace) => [
      form === "full"
        ? `trace ${traceNumber(context.tree, trace.rootId)} of ${context.tree.roots.length}`
        : `trace ${traceNumber(context.tree, trace.rootId)}/${context.tree.roots.length}`,
      DisplayText.plural(SpanTree.traceSpanCounts(context.tree, trace.rootId).reported, "span"),
    ],
  })

const followText = (context: Machine.TimelineContext, form: Form) => {
  if (context.following) {
    return "following"
  }

  return form === "full" ? "not following" : "follow off"
}

const summaryText = (context: Machine.TimelineContext, form: Form, withScope: boolean) =>
  Array.join(
    [
      ...(withScope ? scopeText(context, form) : []),
      ...Option.toArray(windowText(context, form)),
      followText(context, form),
    ],
    " · ",
  )

const isZoomed = (context: Machine.TimelineContext) =>
  Option.exists(
    context.framing,
    (framing) => framing.window.start !== framing.bounds.start || framing.window.end !== framing.bounds.end,
  )

const summaryOf = (context: Machine.TimelineContext): Summary => ({
  full: summaryText(context, "full", true),
  compact: summaryText(context, "compact", true),
  essential: summaryText(context, "compact", !isZoomed(context)),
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

const scopeActionOf = (context: Machine.TimelineContext) =>
  TraceScope.match(context.scope, { AllTraces: () => "one trace", Trace: () => "all traces" })

export const timelinePane = (context: Machine.TimelineContext): TimelinePane => {
  const layout = Machine.layoutOf(context)
  const columns = columnsFor(LayoutBudget.inside(layout.main, layout.roomy).columns)
  const order = TimelineLayout.rowOrder(context.tree, context.scope, context.expanded)
  const details = Machine.detailsOf(context)

  const rows = Option.match(context.framing, {
    onNone: () => [],
    onSome: (framing) =>
      Array.map(
        TimelineLayout.rows(
          {
            tree: context.tree,
            scope: context.scope,
            expanded: context.expanded,
            selected: Option.map(context.selection, (selection) => selection.spanId),
            bounds: framing.bounds,
            window: framing.window,
            width: columns.chart,
            now: context.now,
          },
          { start: context.scrollTop, count: LayoutBudget.tableRows(layout) },
        ),
        (row) => paneRow(row, columns.chart, context.now),
      ),
  })

  return {
    layout,
    title: titleOf(context, layout.main.columns),
    summary: summaryOf(context),
    summaryColumns: LayoutBudget.inside(layout.main, layout.roomy).columns,
    scopeAction: scopeActionOf(context),
    columns,
    ruler: Option.match(context.framing, {
      onNone: () => " ".repeat(columns.chart),
      onSome: (framing) => ruler(framing.window, columns.chart, Machine.originOf(context, framing.bounds).at),
    }),
    rows,
    window: {
      first: context.scrollTop,
      shown: rows.length,
      total: order.length,
      selected: Option.map(context.selection, (selection) => selection.index),
    },
    storeIsEmpty: Array.isReadonlyArrayEmpty(context.tree.roots),
    details,
    detailsTop: Details.shownOffset(context.details.top, details.full.length, Machine.detailsRows(context)),
    detailsCursor: Details.cursorLine(context.details, details.full),
  }
}
