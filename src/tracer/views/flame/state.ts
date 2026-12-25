import * as Array from "effect/Array"
import * as Equal from "effect/Equal"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { scrollTopFor, Viewport } from "@efftui/app/scroll.ts"
import type { Selected } from "@efftui/commands/selection.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { scopeRoot, TraceScope } from "@efftui/tracer/TraceScope.ts"
import * as Details from "@efftui/ui/details.ts"
import * as LayoutBudget from "@efftui/ui/layout-budget.ts"

import * as FlameGraph from "./FlameGraph.ts"
import * as FlameLayout from "./FlameLayout.ts"
import { flameDetails } from "./details.ts"

type DetailsSubject = typeof DetailsSubject.Type

const DetailsSubject = Schema.Struct({ scope: TraceScope, path: Schema.Array(Schema.String) })

export type FlameState = typeof FlameState.Type

export const FlameState = Schema.Struct({
  tree: SpanTree.SpanTreeSchema,
  now: Schema.BigInt,
  scope: TraceScope,
  selected: Schema.Array(Schema.String),
  zoom: Schema.Array(Schema.String),
  rowOffset: Schema.Int,
  body: Viewport,
  detailsFor: DetailsSubject,
  detailsTop: Schema.Int,
})

const allTraces = TraceScope.cases.AllTraces.make({})

export const initialState: FlameState = {
  tree: SpanTree.empty,
  now: 0n,
  scope: allTraces,
  selected: [],
  zoom: [],
  rowOffset: 0,
  body: { columns: 0, rows: 0 },
  detailsFor: { scope: allTraces, path: [] },
  detailsTop: 0,
}

export const graphOf = (state: FlameState) => FlameGraph.flameGraph(state.tree, state.scope, state.now)

export const layoutOf = (state: FlameState) => LayoutBudget.split(state.body, "flame")

export const frameOf = (state: FlameState): FlameLayout.FlameFrame => {
  const layout = layoutOf(state)

  return { root: graphOf(state).root, zoom: state.zoom, width: LayoutBudget.inside(layout.main, layout.roomy).columns }
}

const onZoomPath = (selected: FlameGraph.NamePath, zoom: FlameGraph.NamePath) =>
  FlameGraph.startsWith(zoom, selected) || FlameGraph.startsWith(selected, zoom)

export const rowCount: {
  (zoom: FlameGraph.NamePath): (root: FlameGraph.FlameNode) => number
  (root: FlameGraph.FlameNode, zoom: FlameGraph.NamePath): number
} = Function.dual(
  2,
  (root: FlameGraph.FlameNode, zoom: FlameGraph.NamePath): number =>
    zoom.length +
    Option.match(FlameGraph.nodeAt(root, zoom), {
      onNone: () => 1,
      onSome: FlameGraph.height,
    }),
)

export const graphRows = (state: FlameState) =>
  LayoutBudget.flameRows(layoutOf(state), rowCount(graphOf(state).root, state.zoom))

const detailsSubject = (state: FlameState): DetailsSubject => ({ scope: state.scope, path: state.selected })

const sameSubject = (a: DetailsSubject, b: DetailsSubject) =>
  Equal.equals(scopeRoot(a.scope), scopeRoot(b.scope)) && FlameGraph.samePath(a.path, b.path)

const fittedToGraph = (state: FlameState): FlameState => {
  const { root } = graphOf(state)
  const zoom = FlameGraph.longestExistingPrefix(root, state.zoom)
  const existing = FlameGraph.longestExistingPrefix(root, state.selected)
  const selected = onZoomPath(existing, zoom) ? existing : zoom
  const fitted = { ...state, zoom, selected }
  const subject = detailsSubject(fitted)

  return {
    ...fitted,
    rowOffset: scrollTopFor(state.rowOffset, {
      selectedIndex: selected.length,
      rowCount: rowCount(root, zoom),
      viewportRows: graphRows(fitted).depths,
    }),
    detailsFor: subject,
    detailsTop: sameSubject(state.detailsFor, subject) ? state.detailsTop : 0,
  }
}

const startedAfresh = (state: FlameState): FlameState => ({
  ...state,
  scope: allTraces,
  selected: [],
  zoom: [],
  rowOffset: 0,
})

const sinceLastClear = (state: FlameState, tree: SpanTree.SpanTree) =>
  tree.clears === state.tree.clears ? state : startedAfresh(state)

export const bodyResized: {
  (body: Viewport): (state: FlameState) => FlameState
  (state: FlameState, body: Viewport): FlameState
} = Function.dual(2, (state: FlameState, body: Viewport): FlameState => fittedToGraph({ ...state, body }))

const selecting = (state: FlameState, target: (frame: FlameLayout.FlameFrame) => Option.Option<FlameGraph.NamePath>) =>
  Option.match(target(frameOf(state)), {
    onNone: () => state,
    onSome: (selected) => fittedToGraph({ ...state, selected }),
  })

export const movedToChild = (state: FlameState) =>
  selecting(state, (frame) => FlameLayout.widestChild(frame, state.selected))

export const movedToParent = (state: FlameState) => selecting(state, () => FlameLayout.parentOf(state.selected))

export const movedToPrevious = (state: FlameState) =>
  selecting(state, (frame) => FlameLayout.rowNeighbor(frame, state.selected, -1))

export const movedToNext = (state: FlameState) =>
  selecting(state, (frame) => FlameLayout.rowNeighbor(frame, state.selected, 1))

export const zoomedIn = (state: FlameState) => fittedToGraph({ ...state, zoom: state.selected })

export const zoomReset = (state: FlameState) => fittedToGraph({ ...state, zoom: [] })

export const rootLabel: {
  (rootId: string): (tree: SpanTree.SpanTree) => string
  (tree: SpanTree.SpanTree, rootId: string): string
} = Function.dual(2, (tree: SpanTree.SpanTree, rootId: string): string =>
  SpanTree.find(tree, rootId).pipe(
    Option.map(SpanTree.label),
    Option.getOrElse(() => rootId),
  ),
)

const traceToShow = (state: FlameState, maybeWaterfallTrace: Option.Option<string>) =>
  maybeWaterfallTrace.pipe(
    Option.filter((rootId) => Array.contains(state.tree.roots, rootId)),
    Option.orElse(() => Array.head(state.tree.roots)),
  )

const intoTrace = (path: FlameGraph.NamePath, rootName: string) =>
  FlameGraph.startsWith(path, [rootName]) ? Array.drop(path, 1) : []

const outOfTrace = (state: FlameState, rootId: string): FlameState => {
  const rootName = rootLabel(state.tree, rootId)

  return {
    ...state,
    scope: allTraces,
    selected: [rootName, ...state.selected],
    zoom: Array.isReadonlyArrayEmpty(state.zoom) ? [] : [rootName, ...state.zoom],
  }
}

const outOfEvictedTrace = (state: FlameState, tree: SpanTree.SpanTree): FlameState =>
  TraceScope.match(state.scope, {
    AllTraces: () => state,
    Trace: (trace) => (Array.contains(tree.roots, trace.rootId) ? state : outOfTrace(state, trace.rootId)),
  })

/** A tree that arrives while the pane is hidden is kept, and the selection is fitted to it once the pane shows. */
export const treeChangedWhileHidden: {
  (tree: SpanTree.SpanTree, now: bigint): (state: FlameState) => FlameState
  (state: FlameState, tree: SpanTree.SpanTree, now: bigint): FlameState
} = Function.dual(3, (state: FlameState, tree: SpanTree.SpanTree, now: bigint): FlameState => ({
  ...outOfEvictedTrace(sinceLastClear(state, tree), tree),
  tree,
  now,
}))

export const shown = fittedToGraph

export const treeChanged: {
  (tree: SpanTree.SpanTree, now: bigint): (state: FlameState) => FlameState
  (state: FlameState, tree: SpanTree.SpanTree, now: bigint): FlameState
} = Function.dual(3, (state: FlameState, tree: SpanTree.SpanTree, now: bigint): FlameState =>
  fittedToGraph(treeChangedWhileHidden(state, tree, now)),
)

export const clockTicked: {
  (now: bigint): (state: FlameState) => FlameState
  (state: FlameState, now: bigint): FlameState
} = Function.dual(2, (state: FlameState, now: bigint): FlameState => fittedToGraph({ ...state, now }))

/** Narrows every trace to the one the Waterfall shows, or shows every trace again. */
export const scopeToggled: {
  (maybeWaterfallTrace: Option.Option<string>): (state: FlameState) => FlameState
  (state: FlameState, maybeWaterfallTrace: Option.Option<string>): FlameState
} = Function.dual(2, (state: FlameState, maybeWaterfallTrace: Option.Option<string>): FlameState =>
  TraceScope.match(state.scope, {
    AllTraces: () =>
      Option.match(traceToShow(state, maybeWaterfallTrace), {
        onNone: () => state,
        onSome: (rootId) => {
          const rootName = rootLabel(state.tree, rootId)

          return fittedToGraph({
            ...state,
            scope: TraceScope.cases.Trace.make({ rootId }),
            selected: intoTrace(state.selected, rootName),
            zoom: intoTrace(state.zoom, rootName),
          })
        },
      }),
    Trace: (trace) => fittedToGraph(outOfTrace(state, trace.rootId)),
  }),
)

const selectedPathText = (state: FlameState) => Array.join([graphOf(state).root.name, ...state.selected], " › ")

const selectedName = (state: FlameState) => Option.getOrElse(Array.last(state.selected), () => graphOf(state).root.name)

export const flameSelected = (state: FlameState): Option.Option<Selected> =>
  Option.some({
    copy: Option.some({ name: `the name path of ${selectedName(state)}`, text: selectedPathText(state) }),
    location: Result.fail(
      `${selectedName(state)} stands for every span on its name path, so it has no one source location`,
    ),
  })

export const detailsOf = (state: FlameState) =>
  flameDetails(
    state.tree,
    state.scope,
    graphOf(state).root,
    state.selected,
    LayoutBudget.detailsArea(layoutOf(state)).columns,
  )

export const detailsRows = (state: FlameState) => LayoutBudget.detailsArea(layoutOf(state)).rows

export const detailsScrolled: {
  (by: number): (state: FlameState) => FlameState
  (state: FlameState, by: number): FlameState
} = Function.dual(2, (state: FlameState, by: number): FlameState => ({
  ...state,
  detailsTop: Details.shownOffset(state.detailsTop + by, detailsOf(state).full.length, detailsRows(state)),
}))

/** Whether a running span is in scope, so its box grows with the clock. */
export const isLive = (state: FlameState) => !graphOf(state).settled
