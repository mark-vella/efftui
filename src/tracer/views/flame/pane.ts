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
import * as State from "./state.ts"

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

const titleOf = (state: State.FlameState, columns: number) =>
  endEllipsis(
    `${TraceScope.match(state.scope, {
      AllTraces: () => allTracesTitle(state.tree.roots.length),
      Trace: (trace) => `Flame · trace ${State.rootLabel(state.tree, trace.rootId)}`,
    })}${Array.isReadonlyArrayEmpty(state.zoom) ? "" : " · zoomed"}`,
    Number.max(columns - 6, 0),
  )

const spansIn = (state: State.FlameState) =>
  TraceScope.match(state.scope, {
    AllTraces: () => SpanTree.spanCounts(state.tree),
    Trace: (trace) => SpanTree.traceSpanCounts(state.tree, trace.rootId),
  }).reported

const summaryOf = (state: State.FlameState, roomy: boolean) => {
  const facts = [
    plural(spansIn(state), "span"),
    State.graphOf(state).settled ? "settled" : "live",
    "width = total time, not a timeline",
  ]

  return Array.join(roomy ? ["aggregate by span-name path", ...facts] : facts, " · ")
}

const depthText = (depths: { readonly first: number; readonly shown: number; readonly total: number }) =>
  depths.shown === 0
    ? `${plural(depths.total, "depth")}, none fit`
    : `depth ${depths.first + 1}–${Number.min(depths.first + depths.shown, depths.total)} of ${depths.total}`

export const flamePane = (state: State.FlameState): FlamePane => {
  const layout = State.layoutOf(state)
  const graph = State.graphRows(state)
  const frame = State.frameOf(state)
  const rows = FlameLayout.boxRows(frame, { first: state.rowOffset, count: graph.depths })
  const details = State.detailsOf(state)

  return {
    layout,
    graph,
    title: titleOf(state, layout.main.columns),
    summary: summaryOf(state, layout.roomy),
    depth: depthText({
      first: state.rowOffset,
      shown: graph.depths,
      total: State.rowCount(frame.root, state.zoom),
    }),
    storeIsEmpty: Array.isReadonlyArrayEmpty(state.tree.roots),
    rows: Array.filterMap(rows, (boxes) =>
      Array.isReadonlyArrayNonEmpty(boxes)
        ? Result.succeed({
            depth: Array.headNonEmpty(boxes).depth,
            runs: FlameLayout.paintRow(boxes, frame.width, state.selected),
          })
        : Result.failVoid,
    ),
    details,
    detailsTop: Details.shownOffset(state.detailsTop, details.full.length, State.detailsRows(state)),
  }
}
