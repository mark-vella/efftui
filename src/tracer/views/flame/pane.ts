import * as Array from "effect/Array"
import * as Number from "effect/Number"
import * as Result from "effect/Result"

import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { TraceScope } from "@efftui/tracer/TraceScope.ts"
import * as Details from "@efftui/ui/details.ts"
import { endEllipsis, plural } from "@efftui/ui/display-text.ts"
import type { FlameRows, Split } from "@efftui/ui/layout-budget.ts"

import * as FlameLayout from "./FlameLayout.ts"
import type { FlameRun } from "./FlameLayout.ts"
import * as Machine from "./machine.ts"

export type FlamePane = {
  readonly layout: Split
  readonly graph: FlameRows
  readonly title: string
  readonly summary: string
  readonly depth: string
  readonly storeIsEmpty: boolean
  readonly rows: ReadonlyArray<{ readonly depth: number; readonly runs: ReadonlyArray<FlameRun> }>
  readonly details: Details.DetailsView
  readonly detailsTop: number
}

const allTracesTitle = (traces: number) => {
  if (traces === 0) {
    return "Flame · all traces"
  }

  return traces === 1 ? "Flame · 1 trace" : `Flame · all ${traces} traces`
}

const titleOf = (context: Machine.FlameContext, columns: number) =>
  endEllipsis(
    `${TraceScope.match(context.scope, {
      AllTraces: () => allTracesTitle(context.tree.roots.length),
      Trace: (trace) => `Flame · trace ${Machine.rootLabel(context.tree, trace.rootId)}`,
    })}${Array.isReadonlyArrayEmpty(context.zoom) ? "" : " · zoomed"}`,
    Number.max(columns - 6, 0),
  )

const spansIn = (context: Machine.FlameContext) =>
  TraceScope.match(context.scope, {
    AllTraces: () => SpanTree.spanCounts(context.tree),
    Trace: (trace) => SpanTree.traceSpanCounts(context.tree, trace.rootId),
  }).reported

const summaryOf = (context: Machine.FlameContext, roomy: boolean) => {
  const facts = [
    plural(spansIn(context), "span"),
    Machine.graphOf(context).settled ? "settled" : "live",
    "width = total time, not a timeline",
  ]

  return Array.join(roomy ? ["aggregate by span-name path", ...facts] : facts, " · ")
}

const depthText = (depths: { readonly first: number; readonly shown: number; readonly total: number }) =>
  depths.shown === 0
    ? `${plural(depths.total, "depth")}, none fit`
    : `depth ${depths.first + 1}–${Number.min(depths.first + depths.shown, depths.total)} of ${depths.total}`

export const flamePane = (context: Machine.FlameContext): FlamePane => {
  const layout = Machine.layoutOf(context)
  const graph = Machine.graphRows(context)
  const frame = Machine.frameOf(context)
  const rows = FlameLayout.boxRows(frame, { first: context.rowOffset, count: graph.depths })
  const details = Machine.detailsOf(context)

  return {
    layout,
    graph,
    title: titleOf(context, layout.main.columns),
    summary: summaryOf(context, layout.roomy),
    depth: depthText({
      first: context.rowOffset,
      shown: graph.depths,
      total: Machine.rowCount(frame.root, context.zoom),
    }),
    storeIsEmpty: Array.isReadonlyArrayEmpty(context.tree.roots),
    rows: Array.filterMap(rows, (boxes) =>
      Array.isReadonlyArrayNonEmpty(boxes)
        ? Result.succeed({
            depth: Array.headNonEmpty(boxes).depth,
            runs: FlameLayout.paintRow(boxes, frame.width, context.selected),
          })
        : Result.failVoid,
    ),
    details,
    detailsTop: Details.shownOffset(context.detailsTop, details.full.length, Machine.detailsRows(context)),
  }
}
