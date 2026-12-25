import * as Array from "effect/Array"
import * as BigInt from "effect/BigInt"
import * as Data from "effect/Data"
import * as Duration from "effect/Duration"
import * as Exit from "effect/Exit"
import * as Function from "effect/Function"
import * as HashSet from "effect/HashSet"
import * as Match from "effect/Match"
import * as Number from "effect/Number"
import * as Option from "effect/Option"

import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { TraceScope } from "@efftui/tracer/TraceScope.ts"
import * as ViewWindow from "@efftui/tracer/ViewWindow.ts"
import * as Bars from "@efftui/tracer/bars.ts"

export type BarTone = "external" | "running" | "lastSeen" | "succeeded" | "failed"

export type TimelineRow = {
  readonly spanId: string
  readonly depth: number
  readonly label: string
  readonly hasChildren: boolean
  readonly isExpanded: boolean
  readonly isSelected: boolean
  readonly status: SpanTree.SpanStatus
  readonly tone: BarTone
  readonly bar: Option.Option<Bars.Bar>
}

/** `bounds` is `traceBounds(tree, scope, now)`, and `window` lies inside it. */
export type TimelineView = {
  readonly tree: SpanTree.SpanTree
  readonly scope: TraceScope
  readonly expanded: HashSet.HashSet<string>
  readonly selected: Option.Option<string>
  readonly bounds: ViewWindow.TimeWindow
  readonly window: ViewWindow.TimeWindow
  readonly width: Bars.Cells
  readonly now: bigint
}

type EndedTone = Extract<BarTone, "succeeded" | "failed">

type SpanExtent = Data.TaggedEnum<{
  External: {}
  Running: { readonly start: bigint }
  LastSeen: { readonly range: ViewWindow.TimeRange }
  Ended: { readonly range: ViewWindow.TimeRange; readonly tone: EndedTone }
}>

const SpanExtent = Data.taggedEnum<SpanExtent>()

const isRunningExtent = SpanExtent.$is("Running")

type SpanFacts = {
  readonly label: string
  readonly tone: BarTone
  readonly extent: SpanExtent
}

type Subtree = {
  readonly node: SpanTree.SpanNode
  readonly facts: SpanFacts
  readonly children: ReadonlyArray<Subtree>
  readonly covered: Option.Option<ViewWindow.TimeRange>
  readonly isRunning: boolean
}

type ScopeSpans = {
  readonly roots: ReadonlyArray<Subtree>
  readonly covered: Option.Option<ViewWindow.TimeRange>
  readonly isRunning: boolean
}

/** A visible span in row order, before its bar is measured. */
export type RowEntry = {
  readonly node: SpanTree.SpanNode
  readonly depth: number
  readonly isExpanded: boolean
}

/** `count` rows from `start`, in row order. */
export type RowRange = {
  readonly start: number
  readonly count: number
}

const toneOf = Match.type<SpanExtent>().pipe(
  Match.withReturnType<BarTone>(),
  Match.tagsExhaustive({
    External: () => "external",
    Running: () => "running",
    LastSeen: () => "lastSeen",
    Ended: (ended) => ended.tone,
  }),
)

const drawnUntil = (start: bigint, end: bigint): ViewWindow.TimeRange => ({ start, end: BigInt.max(end, start + 1n) })

const extentOf = (status: SpanTree.SpanStatus): SpanExtent =>
  SpanTree.SpanStatus.$match(status, {
    External: () => SpanExtent.External(),
    Running: (running) => SpanExtent.Running({ start: running.startTime }),
    LastSeen: (lastSeen) => SpanExtent.LastSeen({ range: drawnUntil(lastSeen.startTime, lastSeen.lastSeenAt) }),
    Ended: (ended) =>
      SpanExtent.Ended({
        range: drawnUntil(ended.startTime, ended.startTime + Duration.toNanosUnsafe(ended.duration)),
        tone: Exit.match(ended.exit, { onSuccess: (): EndedTone => "succeeded", onFailure: (): EndedTone => "failed" }),
      }),
  })

const rangeAt = (extent: SpanExtent, now: bigint): Option.Option<ViewWindow.TimeRange> =>
  SpanExtent.$match(extent, {
    External: () => Option.none(),
    Running: (running) => Option.some(drawnUntil(running.start, now)),
    LastSeen: (lastSeen) => Option.some(lastSeen.range),
    Ended: (ended) => Option.some(ended.range),
  })

const ownRange = (extent: SpanExtent): Option.Option<ViewWindow.TimeRange> =>
  SpanExtent.$match(extent, {
    External: () => Option.none(),
    Running: (running) => Option.some(drawnUntil(running.start, running.start)),
    LastSeen: (lastSeen) => Option.some(lastSeen.range),
    Ended: (ended) => Option.some(ended.range),
  })

const factsOf = Function.memoize((node: SpanTree.SpanNode): SpanFacts => {
  const extent = extentOf(SpanTree.status(node))

  return { label: SpanTree.label(node), tone: toneOf(extent), extent }
})

const scopeRoots = (tree: SpanTree.SpanTree, scope: TraceScope): ReadonlyArray<string> =>
  TraceScope.match(scope, {
    AllTraces: () => tree.roots,
    Trace: (trace) => Array.filter(tree.roots, (id) => id === trace.rootId),
  })

const coveredBy = (ranges: ReadonlyArray<ViewWindow.TimeRange>): Option.Option<ViewWindow.TimeRange> =>
  Array.match(ranges, {
    onEmpty: () => Option.none(),
    onNonEmpty: (timed) => {
      const starts = Array.map(timed, (range) => range.start)
      const ends = Array.map(timed, (range) => range.end)

      return Option.some({ start: Array.min(starts, BigInt.Order), end: Array.max(ends, BigInt.Order) })
    },
  })

const subtrees = new WeakMap<SpanTree.SpanNode, Subtree>()

const subtreeOf = (tree: SpanTree.SpanTree, node: SpanTree.SpanNode): Subtree => {
  const built = subtrees.get(node)

  if (built !== undefined) {
    return built
  }

  const facts = factsOf(node)
  const children = subtreesOf(tree, node.children)

  const maybeCovered = coveredBy(
    Array.getSomes([ownRange(facts.extent), ...Array.map(children, (child) => child.covered)]),
  )

  const subtree: Subtree = {
    node,
    facts,
    children,
    covered: maybeCovered,
    isRunning: isRunningExtent(facts.extent) || Array.some(children, (child) => child.isRunning),
  }

  subtrees.set(node, subtree)

  return subtree
}

const subtreesOf = (tree: SpanTree.SpanTree, spanIds: ReadonlyArray<string>): ReadonlyArray<Subtree> => {
  const oldestFirst = Array.reverse(spanIds)

  const found = Array.map(oldestFirst, (spanId) =>
    Option.map(SpanTree.find(tree, spanId), (node) => subtreeOf(tree, node)),
  )

  return Array.getSomes(found)
}

const spansOf = Function.memoize((tree: SpanTree.SpanTree) =>
  Function.memoize((scope: TraceScope): ScopeSpans => {
    const roots = subtreesOf(tree, scopeRoots(tree, scope))

    return {
      roots,
      covered: coveredBy(
        Function.pipe(
          roots,
          Array.map((child) => child.covered),
          Array.getSomes,
        ),
      ),
      isRunning: Array.some(roots, (child) => child.isRunning),
    }
  }),
)

const orderOf = Function.memoize((tree: SpanTree.SpanTree) =>
  Function.memoize((scope: TraceScope) =>
    Function.memoize((expanded: HashSet.HashSet<string>) => {
      const order: Array<RowEntry> = []

      const visit = (subtree: Subtree, depth: number): void => {
        const isExpanded = Array.isReadonlyArrayNonEmpty(subtree.children) && HashSet.has(expanded, subtree.node.spanId)

        order.push({ node: subtree.node, depth, isExpanded })

        if (isExpanded) {
          Array.forEach(subtree.children, (child) => visit(child, depth + 1))
        }
      }

      Array.forEach(Function.pipe(scope, spansOf(tree)).roots, (root) => visit(root, 0))

      return order
    }),
  ),
)

/** Lays out every span of `tree` ahead of its first frame. */
export const layOutAhead = (tree: SpanTree.SpanTree): void => {
  subtreesOf(tree, tree.roots)
}

/**
 * From the earliest start to the latest end of every timed span in scope; a
 * running span ends at `now`, and every span lasts at least a nanosecond.
 * None while the scope holds no timed span.
 */
export const traceBounds: {
  (scope: TraceScope, now: bigint): (tree: SpanTree.SpanTree) => Option.Option<ViewWindow.TimeWindow>
  (tree: SpanTree.SpanTree, scope: TraceScope, now: bigint): Option.Option<ViewWindow.TimeWindow>
} = Function.dual(
  3,
  (tree: SpanTree.SpanTree, scope: TraceScope, now: bigint): Option.Option<ViewWindow.TimeWindow> => {
    const { covered: maybeCovered, isRunning } = Function.pipe(scope, spansOf(tree))

    return Option.flatMap(maybeCovered, (range) =>
      ViewWindow.make({ start: range.start, end: isRunning ? BigInt.max(range.end, now) : range.end }),
    )
  },
)

/** True while a span in scope is still running, so its bar and the bounds grow with `now`. */
export const isRunning: {
  (scope: TraceScope): (tree: SpanTree.SpanTree) => boolean
  (tree: SpanTree.SpanTree, scope: TraceScope): boolean
} = Function.dual(
  2,
  (tree: SpanTree.SpanTree, scope: TraceScope): boolean => Function.pipe(scope, spansOf(tree)).isRunning,
)

/**
 * The visible spans of the scope, oldest trace and oldest child first, as the
 * extension's waterfall reads; the same tree, scope and expansion return the
 * same array.
 */
export const rowOrder: {
  (scope: TraceScope, expanded: HashSet.HashSet<string>): (tree: SpanTree.SpanTree) => ReadonlyArray<RowEntry>
  (tree: SpanTree.SpanTree, scope: TraceScope, expanded: HashSet.HashSet<string>): ReadonlyArray<RowEntry>
} = Function.dual(
  3,
  (tree: SpanTree.SpanTree, scope: TraceScope, expanded: HashSet.HashSet<string>): ReadonlyArray<RowEntry> => {
    const orderIn = Function.pipe(scope, orderOf(tree))

    return orderIn(expanded)
  },
)

const rangeOf = (facts: SpanFacts, bounds: ViewWindow.TimeWindow, now: bigint): ViewWindow.TimeRange =>
  Option.getOrElse(rangeAt(facts.extent, now), () => bounds)

type Eighths = {
  readonly start: number
  readonly end: number
}

const eighthsWithin = (within: {
  readonly start: number
  readonly end: number
  readonly span: number
  readonly width: Bars.Cells
}): Option.Option<Eighths> => {
  if (within.width < 1 || within.end <= 0 || within.start >= within.span) {
    return Option.none()
  }

  const last = within.width * Bars.eighthsPerCell
  const first = Math.min(Math.floor((Math.max(within.start, 0) * last) / within.span), last - 1)

  return Option.some({
    start: first,
    end: Math.min(Math.max(Math.ceil((Math.min(within.end, within.span) * last) / within.span), first + 1), last),
  })
}

const eighthsOf = (
  range: ViewWindow.TimeRange,
  window: ViewWindow.TimeWindow,
  width: Bars.Cells,
): Option.Option<Eighths> =>
  eighthsWithin({
    start: Number.Number(range.start - window.start),
    end: Number.Number(range.end - window.start),
    span: Number.Number(ViewWindow.length(window)),
    width,
  })

const offsetOf = (eighths: number): Bars.CellOffset => ({
  cell: Math.floor(eighths / Bars.eighthsPerCell),
  eighths: eighths % Bars.eighthsPerCell,
})

const barOf = (
  range: ViewWindow.TimeRange,
  window: ViewWindow.TimeWindow,
  width: Bars.Cells,
): Option.Option<Bars.Bar> =>
  Option.map(eighthsOf(range, window, width), (eighths) => ({
    start: offsetOf(eighths.start),
    end: offsetOf(eighths.end),
  }))

/** The rows of `range` in row order, each with its bar measured in the view's window. */
export const rows: {
  (range: RowRange): (view: TimelineView) => ReadonlyArray<TimelineRow>
  (view: TimelineView, range: RowRange): ReadonlyArray<TimelineRow>
} = Function.dual(2, (view: TimelineView, range: RowRange): ReadonlyArray<TimelineRow> =>
  Array.map(rowOrder(view.tree, view.scope, view.expanded).slice(range.start, range.start + range.count), (row) => {
    const facts = factsOf(row.node)

    return {
      spanId: row.node.spanId,
      depth: row.depth,
      label: facts.label,
      hasChildren: Array.isReadonlyArrayNonEmpty(row.node.children),
      isExpanded: row.isExpanded,
      isSelected: Option.contains(view.selected, row.node.spanId),
      status: SpanTree.status(row.node),
      tone: facts.tone,
      bar: barOf(rangeOf(facts, view.bounds, view.now), view.window, view.width),
    }
  }),
)
