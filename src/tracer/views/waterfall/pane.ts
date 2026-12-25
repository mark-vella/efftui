import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"

import { ruler } from "@efftui/tracer/Ruler.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { TraceScope } from "@efftui/tracer/TraceScope.ts"
import type * as ViewWindow from "@efftui/tracer/ViewWindow.ts"
import * as Bars from "@efftui/tracer/bars.ts"
import { cells } from "@efftui/tracer/bars.ts"
import type { BarRun, Cells } from "@efftui/tracer/bars.ts"
import { outcomeOf, durationText, shortDuration } from "@efftui/tracer/span-text.ts"
import type { Expansion, Outcome } from "@efftui/tracer/span-text.ts"
import * as Details from "@efftui/ui/details.ts"
import { cellWidth, displayText, endEllipsis, plural } from "@efftui/ui/display-text.ts"
import type { DisplayText } from "@efftui/ui/display-text.ts"
import { inside, tableRows } from "@efftui/ui/layout-budget.ts"
import type { Split } from "@efftui/ui/layout-budget.ts"
import type { RowWindow } from "@efftui/ui/overflow.ts"

import * as TimelineLayout from "./TimelineLayout.ts"
import type { BarTone, TimelineRow } from "./TimelineLayout.ts"
import { detailsOf, detailsRows, layoutOf, originOf } from "./machine.ts"
import type { TimelineContext } from "./machine.ts"

export const durationCells = 10

export const outcomeCells = 10

export type Columns = {
  readonly name: number
  readonly chart: Cells
}

export type PaneRow = {
  readonly spanId: string
  readonly name: DisplayText
  readonly duration: string
  readonly outcome: Outcome
  readonly tone: BarTone
  readonly runs: ReadonlyArray<BarRun>
  readonly isSelected: boolean
}

export type Summary = {
  readonly full: string
  readonly compact: string
  readonly essential: string
}

export type TimelinePane = {
  readonly layout: Split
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

  return { name: Number.max(inner - fixedCells - chart, 0), chart: cells(chart) }
}

const expansionOf = (row: TimelineRow): Expansion => {
  if (!row.hasChildren) {
    return "leaf"
  }

  return row.isExpanded ? "expanded" : "collapsed"
}

const markers: Record<Expansion, string> = { collapsed: "▸", expanded: "▾", leaf: "·" }

const paneRow = (row: TimelineRow, chart: Cells, now: bigint): PaneRow => ({
  spanId: row.spanId,
  name: displayText(`${"  ".repeat(row.depth)}${markers[expansionOf(row)]} ${row.label}`),
  duration: durationText(row.status, now),
  outcome: outcomeOf(row.status),
  tone: row.tone,
  runs: Option.match(row.bar, {
    onNone: (): ReadonlyArray<BarRun> => [{ text: " ".repeat(chart), fg: "row", bg: "row" }],
    onSome: (bar) => Bars.paint(bar, chart),
  }),
  isSelected: row.isSelected,
})

const rootOf = (context: TimelineContext) =>
  TraceScope.match(context.scope, {
    AllTraces: () => Option.none<SpanTree.SpanNode>(),
    Trace: ({ rootId }) => SpanTree.find(context.tree, rootId),
  })

const traceIdOf = (node: SpanTree.SpanNode) => SpanTree.snapshotOf(node.source).traceId

const titleOf = (context: TimelineContext, columns: number) =>
  endEllipsis(
    Option.match(rootOf(context), {
      onNone: () => "Waterfall · all traces",
      onSome: (root) => `Waterfall · ${SpanTree.label(root)} · ${traceIdOf(root)}`,
    }),
    Number.max(columns - 6, 0),
  )

const offsetText = (nanos: bigint) => (nanos === 0n ? "0" : shortDuration(globalThis.Number(nanos)))

type Form = "full" | "compact"

const windowText = (context: TimelineContext, form: Form) =>
  Option.map(context.framing, ({ bounds, window }) => {
    const origin = originOf(context, bounds)
    const zoomed = window.start !== bounds.start || window.end !== bounds.end

    const range = (shown: ViewWindow.TimeWindow) =>
      `${offsetText(shown.start - origin.at)}–${offsetText(shown.end - origin.at)}`

    if (!zoomed) {
      return range(bounds)
    }

    return form === "full"
      ? `${range(window)} of ${range(bounds)} · zoomed`
      : `zoomed ${range(window)} of ${range(bounds)}`
  })

const traceNumber = (tree: SpanTree.SpanTree, rootId: string) =>
  Option.getOrElse(
    Array.findFirstIndex(tree.roots, (id) => id === rootId),
    () => 0,
  ) + 1

const scopeText = (context: TimelineContext, form: Form) =>
  TraceScope.match(context.scope, {
    AllTraces: () => [
      plural(context.tree.roots.length, "trace"),
      plural(SpanTree.spanCounts(context.tree).reported, "span"),
    ],
    Trace: ({ rootId }) => [
      form === "full"
        ? `trace ${traceNumber(context.tree, rootId)} of ${context.tree.roots.length}`
        : `trace ${traceNumber(context.tree, rootId)}/${context.tree.roots.length}`,
      plural(SpanTree.traceSpanCounts(context.tree, rootId).reported, "span"),
    ],
  })

const followText = (context: TimelineContext, form: Form) => {
  if (context.following) {
    return "following"
  }

  return form === "full" ? "not following" : "follow off"
}

const summaryText = (context: TimelineContext, form: Form, withScope: boolean) =>
  Array.join(
    [
      ...(withScope ? scopeText(context, form) : []),
      ...Option.toArray(windowText(context, form)),
      followText(context, form),
    ],
    " · ",
  )

const isZoomed = (context: TimelineContext) =>
  Option.exists(context.framing, ({ bounds, window }) => window.start !== bounds.start || window.end !== bounds.end)

const summaryOf = (context: TimelineContext): Summary => ({
  full: summaryText(context, "full", true),
  compact: summaryText(context, "compact", true),
  essential: summaryText(context, "compact", !isZoomed(context)),
})

export type FittedSummary = {
  readonly text: string
  readonly withHint: boolean
}

export const fitSummary: {
  (hint: Option.Option<string>, columns: number): (summary: Summary) => FittedSummary
  (summary: Summary, hint: Option.Option<string>, columns: number): FittedSummary
} = Function.dual(3, (summary: Summary, hint: Option.Option<string>, columns: number): FittedSummary => {
  const candidates: Array.NonEmptyReadonlyArray<FittedSummary> = [
    { text: summary.full, withHint: Option.isSome(hint) },
    { text: summary.compact, withHint: Option.isSome(hint) },
    { text: summary.compact, withHint: false },
    { text: summary.essential, withHint: false },
  ]

  const width = ({ text, withHint }: FittedSummary) =>
    cellWidth(withHint ? `${text} · ${Option.getOrElse(hint, () => "")}` : text)

  return Option.getOrElse(
    Array.findFirst(candidates, (candidate) => width(candidate) <= columns),
    () => Array.lastNonEmpty(candidates),
  )
})

const scopeActionOf = (context: TimelineContext) =>
  TraceScope.match(context.scope, { AllTraces: () => "one trace", Trace: () => "all traces" })

export const timelinePane = (context: TimelineContext): TimelinePane => {
  const layout = layoutOf(context)
  const columns = columnsFor(inside(layout.main, layout.roomy).columns)
  const order = TimelineLayout.rowOrder(context.tree, context.scope, context.expanded)
  const details = detailsOf(context)

  const rows = Option.match(context.framing, {
    onNone: () => [],
    onSome: ({ bounds, window }) =>
      Array.map(
        TimelineLayout.rows(
          {
            tree: context.tree,
            scope: context.scope,
            expanded: context.expanded,
            selected: Option.map(context.selection, ({ spanId }) => spanId),
            bounds,
            window,
            width: columns.chart,
            now: context.now,
          },
          { start: context.scrollTop, count: tableRows(layout) },
        ),
        (row) => paneRow(row, columns.chart, context.now),
      ),
  })

  return {
    layout,
    title: titleOf(context, layout.main.columns),
    summary: summaryOf(context),
    summaryColumns: inside(layout.main, layout.roomy).columns,
    scopeAction: scopeActionOf(context),
    columns,
    ruler: Option.match(context.framing, {
      onNone: () => " ".repeat(columns.chart),
      onSome: ({ bounds, window }) => ruler(window, columns.chart, originOf(context, bounds).at),
    }),
    rows,
    window: {
      first: context.scrollTop,
      shown: rows.length,
      total: order.length,
      selected: Option.map(context.selection, ({ index }) => index),
    },
    storeIsEmpty: Array.isReadonlyArrayEmpty(context.tree.roots),
    details,
    detailsTop: Details.shownOffset(context.details.top, details.full.length, detailsRows(context)),
    detailsCursor: Details.cursorLine(context.details, details.full),
  }
}
