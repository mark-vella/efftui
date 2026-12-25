import * as Array from "effect/Array"
import * as BigInt from "effect/BigInt"
import * as Data from "effect/Data"
import * as Duration from "effect/Duration"
import * as Exit from "effect/Exit"
import * as Function from "effect/Function"
import * as HashSet from "effect/HashSet"
import * as Number from "effect/Number"
import * as Option from "effect/Option"

import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { TraceScope } from "@efftui/tracer/TraceScope.ts"
import * as ViewWindow from "@efftui/tracer/ViewWindow.ts"
import type { TimeRange, TimeWindow } from "@efftui/tracer/ViewWindow.ts"
import { eighthsPerCell } from "@efftui/tracer/bars.ts"
import type { Bar, CellOffset, Cells } from "@efftui/tracer/bars.ts"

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
  readonly bar: Option.Option<Bar>
}

/** `bounds` is `traceBounds(tree, scope, now)`, and `window` lies inside it. */
export type TimelineView = {
  readonly tree: SpanTree.SpanTree
  readonly scope: TraceScope
  readonly expanded: HashSet.HashSet<string>
  readonly selected: Option.Option<string>
  readonly bounds: TimeWindow
  readonly window: TimeWindow
  readonly width: Cells
  readonly now: bigint
}

type EndedTone = Extract<BarTone, "succeeded" | "failed">

type SpanExtent = Data.TaggedEnum<{
  External: {}
  Running: { readonly start: bigint }
  LastSeen: { readonly range: TimeRange }
  Ended: { readonly range: TimeRange; readonly tone: EndedTone }
}>

const SpanExtent = Data.taggedEnum<SpanExtent>()

type SpanFacts = {
  readonly label: string
  readonly tone: BarTone
  readonly extent: SpanExtent
}

type Subtree = {
  readonly node: SpanTree.SpanNode
  readonly facts: SpanFacts
  readonly children: ReadonlyArray<Subtree>
  readonly covered: Option.Option<TimeRange>
  readonly isRunning: boolean
}

type ScopeSpans = {
  readonly roots: ReadonlyArray<Subtree>
  readonly covered: Option.Option<TimeRange>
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

const toneOf = SpanExtent.$match({
  External: (): BarTone => "external",
  Running: (): BarTone => "running",
  LastSeen: (): BarTone => "lastSeen",
  Ended: ({ tone }): BarTone => tone,
})

const drawnUntil = (start: bigint, end: bigint): TimeRange => ({ start, end: BigInt.max(end, start + 1n) })

const extentOf = (status: SpanTree.SpanStatus): SpanExtent =>
  SpanTree.SpanStatus.$match(status, {
    External: () => SpanExtent.External(),
    Running: ({ startTime }) => SpanExtent.Running({ start: startTime }),
    LastSeen: ({ startTime, lastSeenAt }) => SpanExtent.LastSeen({ range: drawnUntil(startTime, lastSeenAt) }),
    Ended: ({ startTime, duration, exit }) =>
      SpanExtent.Ended({
        range: drawnUntil(startTime, startTime + Duration.toNanosUnsafe(duration)),
        tone: Exit.match(exit, { onSuccess: (): EndedTone => "succeeded", onFailure: (): EndedTone => "failed" }),
      }),
  })

const rangeAt = (extent: SpanExtent, now: bigint): Option.Option<TimeRange> =>
  SpanExtent.$match(extent, {
    External: () => Option.none(),
    Running: ({ start }) => Option.some(drawnUntil(start, now)),
    LastSeen: ({ range }) => Option.some(range),
    Ended: ({ range }) => Option.some(range),
  })

const ownRange = (extent: SpanExtent): Option.Option<TimeRange> =>
  SpanExtent.$match(extent, {
    External: () => Option.none(),
    Running: ({ start }) => Option.some(drawnUntil(start, start)),
    LastSeen: ({ range }) => Option.some(range),
    Ended: ({ range }) => Option.some(range),
  })

const factsOf = Function.memoize((node: SpanTree.SpanNode): SpanFacts => {
  const extent = extentOf(SpanTree.status(node))

  return { label: SpanTree.label(node), tone: toneOf(extent), extent }
})

const scopeRoots = (tree: SpanTree.SpanTree, scope: TraceScope): ReadonlyArray<string> =>
  TraceScope.match(scope, {
    AllTraces: () => tree.roots,
    Trace: ({ rootId }) => Array.filter(tree.roots, (id) => id === rootId),
  })

const coveredBy = (ranges: ReadonlyArray<TimeRange>): Option.Option<TimeRange> =>
  Array.match(ranges, {
    onEmpty: () => Option.none(),
    onNonEmpty: (timed) =>
      Option.some({
        start: Array.min(
          Array.map(timed, (range) => range.start),
          BigInt.Order,
        ),
        end: Array.max(
          Array.map(timed, (range) => range.end),
          BigInt.Order,
        ),
      }),
  })

const subtrees = new WeakMap<SpanTree.SpanNode, Subtree>()

const subtreeOf = (tree: SpanTree.SpanTree, node: SpanTree.SpanNode): Subtree => {
  const built = subtrees.get(node)

  if (built !== undefined) {
    return built
  }

  const facts = factsOf(node)
  const children = subtreesOf(tree, node.children)
  const covered = coveredBy(Array.getSomes([ownRange(facts.extent), ...Array.map(children, (child) => child.covered)]))

  const subtree: Subtree = {
    node,
    facts,
    children,
    covered,
    isRunning: SpanExtent.$is("Running")(facts.extent) || Array.some(children, ({ isRunning }) => isRunning),
  }

  subtrees.set(node, subtree)

  return subtree
}

const subtreesOf = (tree: SpanTree.SpanTree, spanIds: ReadonlyArray<string>): ReadonlyArray<Subtree> =>
  Array.getSomes(
    Array.map(Array.reverse(spanIds), (spanId) =>
      Option.map(SpanTree.find(tree, spanId), (node) => subtreeOf(tree, node)),
    ),
  )

const spansOf = Function.memoize((tree: SpanTree.SpanTree) =>
  Function.memoize((scope: TraceScope): ScopeSpans => {
    const roots = subtreesOf(tree, scopeRoots(tree, scope))

    return {
      roots,
      covered: coveredBy(Array.getSomes(Array.map(roots, ({ covered }) => covered))),
      isRunning: Array.some(roots, ({ isRunning }) => isRunning),
    }
  }),
)

const orderOf = Function.memoize((tree: SpanTree.SpanTree) =>
  Function.memoize((scope: TraceScope) =>
    Function.memoize((expanded: HashSet.HashSet<string>) => {
      const order: Array<RowEntry> = []

      const visit = ({ node, children }: Subtree, depth: number): void => {
        const isExpanded = Array.isReadonlyArrayNonEmpty(children) && HashSet.has(expanded, node.spanId)

        order.push({ node, depth, isExpanded })

        if (isExpanded) {
          children.forEach((child) => visit(child, depth + 1))
        }
      }

      spansOf(tree)(scope).roots.forEach((root) => visit(root, 0))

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
  (scope: TraceScope, now: bigint): (tree: SpanTree.SpanTree) => Option.Option<TimeWindow>
  (tree: SpanTree.SpanTree, scope: TraceScope, now: bigint): Option.Option<TimeWindow>
} = Function.dual(3, (tree: SpanTree.SpanTree, scope: TraceScope, now: bigint): Option.Option<TimeWindow> => {
  const { covered, isRunning } = spansOf(tree)(scope)

  return Option.flatMap(covered, ({ start, end }) =>
    ViewWindow.make({ start, end: isRunning ? BigInt.max(end, now) : end }),
  )
})

/** True while a span in scope is still running, so its bar and the bounds grow with `now`. */
export const isRunning: {
  (scope: TraceScope): (tree: SpanTree.SpanTree) => boolean
  (tree: SpanTree.SpanTree, scope: TraceScope): boolean
} = Function.dual(2, (tree: SpanTree.SpanTree, scope: TraceScope): boolean => spansOf(tree)(scope).isRunning)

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
  (tree: SpanTree.SpanTree, scope: TraceScope, expanded: HashSet.HashSet<string>): ReadonlyArray<RowEntry> =>
    orderOf(tree)(scope)(expanded),
)

const rangeOf = ({ extent }: SpanFacts, bounds: TimeWindow, now: bigint): TimeRange =>
  Option.getOrElse(rangeAt(extent, now), () => bounds)

type Eighths = {
  readonly start: number
  readonly end: number
}

const eighthsWithin = (start: number, end: number, span: number, width: Cells): Option.Option<Eighths> => {
  if (width < 1 || end <= 0 || start >= span) {
    return Option.none()
  }

  const last = width * eighthsPerCell
  const first = Math.min(Math.floor((Math.max(start, 0) * last) / span), last - 1)

  return Option.some({
    start: first,
    end: Math.min(Math.max(Math.ceil((Math.min(end, span) * last) / span), first + 1), last),
  })
}

const eighthsOf = (range: TimeRange, window: TimeWindow, width: Cells): Option.Option<Eighths> =>
  eighthsWithin(
    Number.Number(range.start - window.start),
    Number.Number(range.end - window.start),
    Number.Number(ViewWindow.length(window)),
    width,
  )

const offsetOf = (eighths: number): CellOffset => ({
  cell: Math.floor(eighths / eighthsPerCell),
  eighths: eighths % eighthsPerCell,
})

const barOf = (range: TimeRange, window: TimeWindow, width: Cells): Option.Option<Bar> =>
  Option.map(eighthsOf(range, window, width), ({ start, end }) => ({ start: offsetOf(start), end: offsetOf(end) }))

/** The rows of `range` in row order, each with its bar measured in the view's window. */
export const rows: {
  (range: RowRange): (view: TimelineView) => ReadonlyArray<TimelineRow>
  (view: TimelineView, range: RowRange): ReadonlyArray<TimelineRow>
} = Function.dual(2, (view: TimelineView, range: RowRange): ReadonlyArray<TimelineRow> =>
  Array.map(
    rowOrder(view.tree, view.scope, view.expanded).slice(range.start, range.start + range.count),
    ({ node, depth, isExpanded }) => {
      const facts = factsOf(node)

      return {
        spanId: node.spanId,
        depth,
        label: facts.label,
        hasChildren: Array.isReadonlyArrayNonEmpty(node.children),
        isExpanded,
        isSelected: Option.contains(view.selected, node.spanId),
        status: SpanTree.status(node),
        tone: facts.tone,
        bar: barOf(rangeOf(facts, view.bounds, view.now), view.window, view.width),
      }
    },
  ),
)
