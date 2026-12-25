import * as Array from "effect/Array"
import * as BigInt from "effect/BigInt"
import * as Equal from "effect/Equal"
import * as Function from "effect/Function"
import * as HashMap from "effect/HashMap"
import * as HashSet from "effect/HashSet"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { scrollTopFor, Viewport } from "@efftui/app/scroll.ts"
import type { Selected } from "@efftui/commands/selection.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { scopeRoot, TraceScope } from "@efftui/tracer/TraceScope.ts"
import * as ViewWindow from "@efftui/tracer/ViewWindow.ts"
import * as SpanDetails from "@efftui/tracer/details.ts"
import * as Details from "@efftui/ui/details.ts"
import * as LayoutBudget from "@efftui/ui/layout-budget.ts"

import * as TimelineLayout from "./TimelineLayout.ts"

type Selection = typeof Selection.Type

const Selection = Schema.Struct({ spanId: Schema.String, index: Schema.Int })

type Framing = typeof Framing.Type

const Framing = Schema.Struct({ bounds: ViewWindow.TimeWindowSchema, window: ViewWindow.TimeWindowSchema })

type Held = typeof Held.Type

const Held = Schema.Literals(["nothing", "scope", "span", "scopeAndSpan"])

const holdsSpan = (held: Held) => held === "span" || held === "scopeAndSpan"

const holdsChosenScope = (held: Held) => held === "scope" || held === "scopeAndSpan"

const withSpanHeld = (held: Held): Held => (holdsChosenScope(held) ? "scopeAndSpan" : "span")

const withScopeHeld = (held: Held): Held => (holdsSpan(held) ? "scopeAndSpan" : "scope")

export type TimelineState = typeof TimelineState.Type

export const TimelineState = Schema.Struct({
  tree: SpanTree.SpanTreeSchema,
  scope: TraceScope,
  held: Held,
  expanded: Schema.HashSet(Schema.String),
  selection: Selection.pipe(Schema.Option),
  framing: Framing.pipe(Schema.Option),
  following: Schema.Boolean,
  now: Schema.BigInt,
  origin: Schema.BigInt.pipe(Schema.Option),
  scrollTop: Schema.Int,
  body: Viewport,
  details: Details.LineCursor,
})

export const layoutOf = (state: TimelineState) => LayoutBudget.split(state.body, "row")

const visibleRows = Function.flow(layoutOf, LayoutBudget.tableRows)

const allTraces = TraceScope.cases.AllTraces.make({})

export const initialState: TimelineState = {
  tree: SpanTree.empty,
  scope: allTraces,
  held: "nothing",
  expanded: HashSet.empty(),
  selection: Option.none(),
  framing: Option.none(),
  following: true,
  now: 0n,
  origin: Option.none(),
  scrollTop: 0,
  body: { columns: 0, rows: 0 },
  details: Details.cursorAtTop,
}

const orderOf = (state: TimelineState) => TimelineLayout.rowOrder(state.tree, state.scope, state.expanded)

const showsWholeTrace = (framing: Framing) =>
  framing.window.start === framing.bounds.start && framing.window.end === framing.bounds.end

const followedWindow = (previous: Framing, bounds: ViewWindow.TimeWindow): ViewWindow.TimeRange =>
  showsWholeTrace(previous) ? bounds : { start: bounds.end - ViewWindow.length(previous.window), end: bounds.end }

const frame = (asked: { readonly bounds: ViewWindow.TimeWindow; readonly window: ViewWindow.TimeRange }): Framing => ({
  bounds: asked.bounds,
  window: ViewWindow.clamp(asked.window, asked.bounds),
})

const reframed = (state: TimelineState, bounds: ViewWindow.TimeWindow): Framing =>
  frame({
    bounds,
    window: Option.match(state.framing, {
      onNone: () => bounds,
      onSome: (previous) => (state.following ? followedWindow(previous, bounds) : previous.window),
    }),
  })

const fitted = (bounds: ViewWindow.TimeWindow): Framing => frame({ bounds, window: bounds })

const earliestOriginSinceClear = (maybeOrigin: Option.Option<bigint>, maybeFraming: Option.Option<Framing>) =>
  Option.match(maybeFraming, {
    onNone: () => maybeOrigin,
    onSome: (framing) =>
      maybeOrigin.pipe(
        Option.match({ onNone: () => framing.bounds.start, onSome: (seen) => BigInt.min(seen, framing.bounds.start) }),
        Option.some,
      ),
  })

const selectionAt = (order: ReadonlyArray<TimelineLayout.RowEntry>, index: number): Option.Option<Selection> => {
  const clamped = Number.clamp(index, { minimum: 0, maximum: Number.max(order.length - 1, 0) })

  return Array.get(order, clamped).pipe(Option.map((entry) => ({ spanId: entry.node.spanId, index: clamped })))
}

const followSelection = (order: ReadonlyArray<TimelineLayout.RowEntry>, maybeSelection: Option.Option<Selection>) =>
  Option.flatMap(maybeSelection, (selected) =>
    Array.findFirstIndex(order, (entry) => entry.node.spanId === selected.spanId).pipe(
      Option.match({
        onNone: () => selectionAt(order, selected.index),
        onSome: (found) => Option.some({ spanId: selected.spanId, index: found }),
      }),
    ),
  )

const selectedIndex = (maybeSelection: Option.Option<Selection>) =>
  Option.match(maybeSelection, { onNone: () => 0, onSome: (selected) => selected.index })

const scrolled = (
  state: TimelineState,
  order: ReadonlyArray<TimelineLayout.RowEntry>,
  maybeSelection: Option.Option<Selection>,
) => scrollTopFor(state.scrollTop, selectedIndex(maybeSelection), order.length, visibleRows(state))

const detailsSubject = (maybeSelection: Option.Option<Selection>) =>
  Option.map(maybeSelection, (selected) => selected.spanId)

const placed = (
  state: TimelineState,
  order: ReadonlyArray<TimelineLayout.RowEntry>,
  maybeSelection: Option.Option<Selection>,
) => ({
  selection: maybeSelection,
  scrollTop: scrolled(state, order, maybeSelection),
  details: Equal.equals(detailsSubject(state.selection), detailsSubject(maybeSelection))
    ? state.details
    : Details.cursorAtTop,
})

const scopeIn = (tree: SpanTree.SpanTree, scope: TraceScope) =>
  Option.match(scopeRoot(scope), {
    onNone: () => scope,
    onSome: (rootId) => (Array.contains(tree.roots, rootId) ? scope : allTraces),
  })

const traceOf = (rootId: string) => TraceScope.cases.Trace.make({ rootId })

const ancestorsOf = (tree: SpanTree.SpanTree, spanId: string): ReadonlyArray<string> =>
  SpanTree.find(tree, spanId).pipe(
    Option.flatMap(SpanTree.parentId),
    Option.filter((parent) => HashMap.has(tree.nodes, parent)),
    Option.match({ onNone: () => [], onSome: (parent) => [parent, ...ancestorsOf(tree, parent)] }),
  )

/** What the pane is told: the store's tree, and the span the Tree view has under its cursor. */
type Told = { readonly tree: SpanTree.SpanTree; readonly treeSpan: Option.Option<string> }

const treeSpanIn = (told: Told) => Option.filter(told.treeSpan, (spanId) => HashMap.has(told.tree.nodes, spanId))

const rootOf = (tree: SpanTree.SpanTree, spanId: string) =>
  Function.pipe(
    ancestorsOf(tree, spanId),
    Array.last,
    Option.getOrElse(() => spanId),
  )

const automaticScope = (told: Told): TraceScope =>
  treeSpanIn(told).pipe(
    Option.map((spanId) => rootOf(told.tree, spanId)),
    Option.orElse(() => Array.head(told.tree.roots)),
    Option.match({ onNone: () => allTraces, onSome: traceOf }),
  )

const keptScope = (state: TimelineState, told: Told) => {
  const kept = scopeIn(told.tree, state.scope)

  return !holdsChosenScope(state.held) && Option.isNone(scopeRoot(kept)) ? automaticScope(told) : kept
}

const shownScope = (state: TimelineState, told: Told) =>
  state.held === "nothing" ? automaticScope(told) : keptScope(state, told)

const automaticSpan = (told: Told, scope: TraceScope) =>
  TraceScope.match(scope, {
    AllTraces: () => treeSpanIn(told).pipe(Option.orElse(() => Array.head(told.tree.roots))),
    Trace: (trace) =>
      treeSpanIn(told).pipe(
        Option.filter((spanId) => rootOf(told.tree, spanId) === trace.rootId),
        Option.getOrElse(() => trace.rootId),
        Option.some,
      ),
  })

const automaticallySelected = (state: TimelineState, told: Told, scope: TraceScope) =>
  Option.match(automaticSpan(told, scope), {
    onNone: () => ({ expanded: state.expanded, selection: Option.none<Selection>() }),
    onSome: (spanId) => {
      const expanded = Array.reduce(ancestorsOf(told.tree, spanId), state.expanded, (shown, parent) =>
        HashSet.add(shown, parent),
      )

      const order = TimelineLayout.rowOrder(told.tree, scope, expanded)

      return {
        expanded,
        selection: Array.findFirstIndex(order, (entry) => entry.node.spanId === spanId).pipe(
          Option.map((index) => ({ spanId, index })),
        ),
      }
    },
  })

type Reselects = (state: TimelineState, sameScope: boolean) => boolean

const reselectsOnShow: Reselects = (state) => !holdsSpan(state.held)

const reselectsOnChange: Reselects = (state, sameScope) =>
  !holdsSpan(state.held) && (Option.isNone(state.selection) || !sameScope)

const startedAfresh = (state: TimelineState): TimelineState => ({
  ...state,
  scope: allTraces,
  held: "nothing",
  expanded: HashSet.empty(),
  selection: Option.none(),
  framing: Option.none(),
  origin: Option.none(),
  scrollTop: 0,
  following: true,
  details: Details.cursorAtTop,
})

const sinceLastClear = (state: TimelineState, tree: SpanTree.SpanTree) =>
  tree.clears === state.tree.clears ? state : startedAfresh(state)

/** A tree that arrives while the pane is hidden is kept, and framed only once the pane shows. */
export const treeChangedWhileHidden: {
  (tree: SpanTree.SpanTree, now: bigint): (state: TimelineState) => TimelineState
  (state: TimelineState, tree: SpanTree.SpanTree, now: bigint): TimelineState
} = Function.dual(3, (state: TimelineState, tree: SpanTree.SpanTree, now: bigint): TimelineState => ({
  ...sinceLastClear(state, tree),
  tree,
  now,
}))

type Arrival = Told & { readonly now: bigint }

const withTree = (
  current: TimelineState,
  arrival: Arrival,
  pick: (state: TimelineState, told: Told) => TraceScope,
  reselects: Reselects,
): TimelineState => {
  const { tree, now } = arrival
  const state = sinceLastClear(current, tree)
  const scope = pick(state, arrival)
  const sameScope = Equal.equals(scopeRoot(scope), scopeRoot(state.scope))

  const { expanded, selection: maybeSelection } = reselects(state, sameScope)
    ? automaticallySelected(state, arrival, scope)
    : {
        expanded: state.expanded,
        selection: followSelection(TimelineLayout.rowOrder(tree, scope, state.expanded), state.selection),
      }

  const order = TimelineLayout.rowOrder(tree, scope, expanded)

  const maybeFraming = Option.map(TimelineLayout.traceBounds(tree, scope, now), (bounds) =>
    sameScope ? reframed(state, bounds) : fitted(bounds),
  )

  return {
    ...state,
    tree,
    now,
    scope,
    expanded,
    framing: maybeFraming,
    following: sameScope ? state.following : true,
    origin: earliestOriginSinceClear(state.origin, maybeFraming),
    ...placed(state, order, maybeSelection),
  }
}

export const treeChanged: {
  (arrival: Arrival): (state: TimelineState) => TimelineState
  (state: TimelineState, arrival: Arrival): TimelineState
} = Function.dual(2, (state: TimelineState, arrival: Arrival): TimelineState =>
  withTree(state, arrival, keptScope, reselectsOnChange),
)

export const shown: {
  (maybeTreeSpan: Option.Option<string>): (state: TimelineState) => TimelineState
  (state: TimelineState, maybeTreeSpan: Option.Option<string>): TimelineState
} = Function.dual(2, (state: TimelineState, maybeTreeSpan: Option.Option<string>): TimelineState =>
  withTree(state, { tree: state.tree, now: state.now, treeSpan: maybeTreeSpan }, shownScope, reselectsOnShow),
)

export const clockTicked: {
  (now: bigint): (state: TimelineState) => TimelineState
  (state: TimelineState, now: bigint): TimelineState
} = Function.dual(2, (state: TimelineState, now: bigint): TimelineState => ({
  ...state,
  now,
  framing: Option.map(TimelineLayout.traceBounds(state.tree, state.scope, now), (bounds) => reframed(state, bounds)),
}))

export const bodyResized: {
  (body: Viewport): (state: TimelineState) => TimelineState
  (state: TimelineState, body: Viewport): TimelineState
} = Function.dual(2, (state: TimelineState, body: Viewport): TimelineState => {
  const resized = { ...state, body }

  return { ...resized, scrollTop: scrolled(resized, orderOf(resized), resized.selection) }
})

const select = (
  state: TimelineState,
  index: (order: ReadonlyArray<TimelineLayout.RowEntry>) => number,
): TimelineState => {
  const order = orderOf(state)

  const maybeSelection = selectionAt(order, index(order))

  return {
    ...state,
    ...placed(state, order, maybeSelection),
    held: Option.isSome(maybeSelection) ? withSpanHeld(state.held) : state.held,
  }
}

export const cursorMoved: {
  (by: number): (state: TimelineState) => TimelineState
  (state: TimelineState, by: number): TimelineState
} = Function.dual(2, (state: TimelineState, by: number): TimelineState =>
  select(state, (order) =>
    Option.match(state.selection, {
      onNone: () => (by > 0 ? 0 : order.length - 1),
      onSome: (selected) => selected.index + by,
    }),
  ),
)

const newestRootIndex = (order: ReadonlyArray<TimelineLayout.RowEntry>) =>
  Array.findLastIndex(order, (entry) => entry.depth === 0).pipe(Option.getOrElse(() => 0))

export const wentToNewest = (state: TimelineState) => select(state, newestRootIndex)

const selectedEntry = (state: TimelineState) =>
  Option.flatMap(state.selection, (selected) => Array.get(orderOf(state), selected.index))

const withExpanded = (state: TimelineState, expanded: HashSet.HashSet<string>): TimelineState => {
  const order = TimelineLayout.rowOrder(state.tree, state.scope, expanded)

  return {
    ...state,
    expanded,
    held: withSpanHeld(state.held),
    ...placed(state, order, followSelection(order, state.selection)),
  }
}

export const rowExpanded = (state: TimelineState) =>
  selectedEntry(state).pipe(
    Option.filter((entry) => Array.isReadonlyArrayNonEmpty(entry.node.children) && !entry.isExpanded),
    Option.match({
      onNone: () => state,
      onSome: (entry) => withExpanded(state, HashSet.add(state.expanded, entry.node.spanId)),
    }),
  )

const parentIndex = (
  order: ReadonlyArray<TimelineLayout.RowEntry>,
  child: { readonly index: number; readonly depth: number },
) => {
  const above = Array.take(order, child.index)

  return Array.findLastIndex(above, (entry) => entry.depth < child.depth)
}

export const rowCollapsed = (state: TimelineState) =>
  Option.match(selectedEntry(state), {
    onNone: () => state,
    onSome: (entry) =>
      entry.isExpanded
        ? withExpanded(state, HashSet.remove(state.expanded, entry.node.spanId))
        : Option.match(parentIndex(orderOf(state), { index: selectedIndex(state.selection), depth: entry.depth }), {
            onNone: () => state,
            onSome: (index) => select(state, () => index),
          }),
  })

const startOf = (node: SpanTree.SpanNode): Option.Option<bigint> =>
  SpanTree.SpanStatus.$match(SpanTree.status(node), {
    External: () => Option.none(),
    Running: (timing) => Option.some(timing.startTime),
    LastSeen: (timing) => Option.some(timing.startTime),
    Ended: (timing) => Option.some(timing.startTime),
  })

const zoomFocus = (state: TimelineState, window: ViewWindow.TimeWindow) =>
  selectedEntry(state).pipe(
    Option.flatMap((entry) => startOf(entry.node)),
    Option.getOrElse(() => window.start + ViewWindow.length(window) / 2n),
  )

const windowMoved = (state: TimelineState, move: (framing: Framing) => ViewWindow.TimeWindow): TimelineState =>
  Option.match(state.framing, {
    onNone: () => state,
    onSome: (framing) => ({
      ...state,
      framing: Option.some(frame({ bounds: framing.bounds, window: move(framing) })),
      following: false,
    }),
  })

const zoomed = (factor: ViewWindow.ZoomFactor) => (state: TimelineState) =>
  windowMoved(state, (framing) =>
    ViewWindow.zoom({
      window: framing.window,
      bounds: framing.bounds,
      factor,
      focus: zoomFocus(state, framing.window),
    }),
  )

export const zoomedIn = zoomed(ViewWindow.ZoomFactor(0.5))

export const zoomedOut = zoomed(ViewWindow.ZoomFactor(2))

const panned = (fraction: ViewWindow.PanFraction) => (state: TimelineState) =>
  windowMoved(state, (framing) => ViewWindow.pan({ window: framing.window, bounds: framing.bounds, fraction }))

export const pannedEarlier = panned(ViewWindow.PanFraction(-0.25))

export const pannedLater = panned(ViewWindow.PanFraction(0.25))

export const followToggled = (state: TimelineState): TimelineState =>
  state.following
    ? { ...state, following: false }
    : {
        ...state,
        following: true,
        framing: Option.map(state.framing, (previous) =>
          frame({ bounds: previous.bounds, window: followedWindow(previous, previous.bounds) }),
        ),
      }

export const windowFitted = (state: TimelineState): TimelineState => ({
  ...state,
  framing: Option.map(state.framing, (framing) => fitted(framing.bounds)),
  following: true,
})

const rootEntryAtOrAbove = (order: ReadonlyArray<TimelineLayout.RowEntry>, index: number) =>
  Function.pipe(
    order,
    Array.take(index + 1),
    Array.findLast((entry) => entry.depth === 0),
  )

const rootOfSelection = (state: TimelineState) => {
  const order = orderOf(state)

  return rootEntryAtOrAbove(order, selectedIndex(state.selection)).pipe(
    Option.orElse(() => Array.findLast(order, (entry) => entry.depth === 0)),
    Option.map((entry) => entry.node.spanId),
  )
}

const narrowedScope = (state: TimelineState): TraceScope =>
  TraceScope.match(state.scope, {
    AllTraces: () =>
      Option.match(rootOfSelection(state), {
        onNone: () => allTraces,
        onSome: traceOf,
      }),
    Trace: () => allTraces,
  })

export const scopeToggled = (state: TimelineState): TimelineState => {
  const scope = narrowedScope(state)
  const maybeFraming = Option.map(TimelineLayout.traceBounds(state.tree, scope, state.now), fitted)
  const order = TimelineLayout.rowOrder(state.tree, scope, state.expanded)

  return {
    ...state,
    scope,
    held: withScopeHeld(state.held),
    framing: maybeFraming,
    following: true,
    origin: earliestOriginSinceClear(state.origin, maybeFraming),
    ...placed(state, order, followSelection(order, state.selection)),
  }
}

export const selectedTraceRoot = (state: TimelineState): Option.Option<string> =>
  TraceScope.match(state.scope, {
    AllTraces: () =>
      state.selection.pipe(
        Option.flatMap((selected) => rootEntryAtOrAbove(orderOf(state), selected.index)),
        Option.map((entry) => entry.node.spanId),
      ),
    Trace: (trace) => Option.some(trace.rootId),
  })

/** The selected span: it copies its span ID and reveals the source location its trace attribute names. */
export const timelineSelected = (state: TimelineState): Option.Option<Selected> =>
  state.selection.pipe(
    Option.flatMap((selected) => SpanTree.find(state.tree, selected.spanId)),
    Option.map((node) => ({
      copy: Option.some({ name: `the span ID of ${SpanTree.label(node)}`, text: node.spanId }),
      location: SpanTree.revealedLocation(node),
    })),
  )

export const originOf: {
  (bounds: ViewWindow.TimeWindow): (state: TimelineState) => SpanDetails.Origin
  (state: TimelineState, bounds: ViewWindow.TimeWindow): SpanDetails.Origin
} = Function.dual(2, (state: TimelineState, bounds: ViewWindow.TimeWindow): SpanDetails.Origin =>
  TraceScope.match(state.scope, {
    AllTraces: () => SpanDetails.Origin.FirstSpan({ at: Option.getOrElse(state.origin, () => bounds.start) }),
    Trace: (trace) =>
      SpanTree.find(state.tree, trace.rootId).pipe(
        Option.flatMap(startOf),
        Option.match({
          onNone: () => SpanDetails.Origin.FirstTimedSpan({ at: bounds.start }),
          onSome: (at) => SpanDetails.Origin.TraceRoot({ at }),
        }),
      ),
  }),
)

export const detailsOf = (state: TimelineState): Details.DetailsView =>
  state.selection.pipe(
    Option.flatMap((selected) =>
      SpanDetails.spanDetails(
        state.tree,
        selected.spanId,
        state.now,
        Option.map(state.framing, (framing) => originOf(state, framing.bounds)),
      ),
    ),
    Option.getOrElse(() => SpanDetails.noSpanDetails),
  )

export const detailsRows = (state: TimelineState) => LayoutBudget.detailsArea(layoutOf(state)).rows

export const detailsMoved: {
  (by: number): (state: TimelineState) => TimelineState
  (state: TimelineState, by: number): TimelineState
} = Function.dual(2, (state: TimelineState, by: number): TimelineState => ({
  ...state,
  details: Details.movedCursor(state.details, detailsOf(state).full, detailsRows(state), by),
}))

export const timelineDetailsSelected = (state: TimelineState): Option.Option<Selected> =>
  Option.map(timelineSelected(state), (selected) => ({
    ...selected,
    copy: Details.copyAtCursor(state.details, detailsOf(state).full),
  }))

/** Whether a running span is in scope, so its bar and the time axis grow with the clock. */
export const isLive = (state: TimelineState) => TimelineLayout.isRunning(state.tree, state.scope)
