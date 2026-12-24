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
import { detailsOf, detailsRows, frameOf, graphOf, graphRows, layoutOf, rootLabel, rowCount } from "./machine.ts"
import type { FlameContext } from "./machine.ts"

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

const titleOf = (context: FlameContext, columns: number) =>
  endEllipsis(
    `${TraceScope.match(context.scope, {
      AllTraces: () => allTracesTitle(context.tree.roots.length),
      Trace: ({ rootId }) => `Flame · trace ${rootLabel(context.tree, rootId)}`,
    })}${Array.isReadonlyArrayEmpty(context.zoom) ? "" : " · zoomed"}`,
    Number.max(columns - 6, 0),
  )

const spansIn = (context: FlameContext) =>
  TraceScope.match(context.scope, {
    AllTraces: () => SpanTree.spanCounts(context.tree),
    Trace: ({ rootId }) => SpanTree.traceSpanCounts(context.tree, rootId),
  }).reported

const summaryOf = (context: FlameContext, roomy: boolean) => {
  const facts = [
    plural(spansIn(context), "span"),
    graphOf(context).settled ? "settled" : "live",
    "width = total time, not a timeline",
  ]

  return Array.join(roomy ? ["aggregate by span-name path", ...facts] : facts, " · ")
}

const depthText = (first: number, shown: number, total: number) =>
  shown === 0
    ? `${plural(total, "depth")}, none fit`
    : `depth ${first + 1}–${Number.min(first + shown, total)} of ${total}`

export const flamePane = (context: FlameContext): FlamePane => {
  const layout = layoutOf(context)
  const graph = graphRows(context)
  const frame = frameOf(context)
  const rows = FlameLayout.boxRows(frame, { first: context.rowOffset, count: graph.depths })
  const details = detailsOf(context)

  return {
    layout,
    graph,
    title: titleOf(context, layout.main.columns),
    summary: summaryOf(context, layout.roomy),
    depth: depthText(context.rowOffset, graph.depths, rowCount(frame.root, context.zoom)),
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
    detailsTop: Details.shownOffset(context.detailsTop, details.full.length, detailsRows(context)),
  }
}
