import * as Array from "effect/Array"
import * as BigInt from "effect/BigInt"
import * as Equal from "effect/Equal"
import * as Function from "effect/Function"
import * as HashMap from "effect/HashMap"
import * as HashSet from "effect/HashSet"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { EventFromLogic } from "xstate"

import { scrollTopFor, Viewport } from "@efftui/app/scroll.ts"
import { selectionActions, selectionEvents } from "@efftui/commands/CommandRequests.ts"
import type { Selected } from "@efftui/commands/selection.ts"
import { clockTicks, stampedTreeChanges } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { scopeRoot, TraceScope } from "@efftui/tracer/TraceScope.ts"
import * as ViewWindow from "@efftui/tracer/ViewWindow.ts"
import { PanFraction, TimeWindowSchema, ZoomFactor } from "@efftui/tracer/ViewWindow.ts"
import type { TimeRange, TimeWindow } from "@efftui/tracer/ViewWindow.ts"
import { noSpanDetails, Origin, spanDetails } from "@efftui/tracer/details.ts"
import * as Details from "@efftui/ui/details.ts"
import { detailsArea, split, tableRows } from "@efftui/ui/layout-budget.ts"
import { setupEffect } from "@xstate/effect"

import * as TimelineLayout from "./TimelineLayout.ts"
import type { RowEntry } from "./TimelineLayout.ts"

const zoomIn = ZoomFactor(0.5)

const zoomOut = ZoomFactor(2)

const panEarlier = PanFraction(-0.25)

const panLater = PanFraction(0.25)

const Selection = Schema.Struct({ spanId: Schema.String, index: Schema.Int })

type Selection = typeof Selection.Type

const Framing = Schema.Struct({ bounds: TimeWindowSchema, window: TimeWindowSchema })

type Framing = typeof Framing.Type

const Held = Schema.Literals(["nothing", "scope", "span", "scopeAndSpan"])

type Held = typeof Held.Type

const holdsSpan = (held: Held) => held === "span" || held === "scopeAndSpan"

const holdsChosenScope = (held: Held) => held === "scope" || held === "scopeAndSpan"

const withSpanHeld = (held: Held): Held => (holdsChosenScope(held) ? "scopeAndSpan" : "span")

const withScopeHeld = (held: Held): Held => (holdsSpan(held) ? "scopeAndSpan" : "scope")

const TimelineContext = Schema.Struct({
  tree: SpanTree.SpanTreeSchema,
  scope: TraceScope,
  held: Held,
  treeSpan: Schema.Option(Schema.String),
  expanded: Schema.HashSet(Schema.String),
  selection: Schema.Option(Selection),
  framing: Schema.Option(Framing),
  following: Schema.Boolean,
  now: Schema.BigInt,
  origin: Schema.Option(Schema.BigInt),
  scrollTop: Schema.Int,
  body: Viewport,
  details: Details.LineCursor,
})

export type TimelineContext = typeof TimelineContext.Type

export const layoutOf = (context: TimelineContext) => split(context.body, "row")

const visibleRows = (context: TimelineContext) => tableRows(layoutOf(context))

const allTraces = TraceScope.cases.AllTraces.make({})

const orderOf = (context: TimelineContext) => TimelineLayout.rowOrder(context.tree, context.scope, context.expanded)

const sameRange = (a: TimeWindow, b: TimeWindow) => a.start === b.start && a.end === b.end

const windowAtEnd = (window: TimeWindow, bounds: TimeWindow): TimeRange => ({
  start: bounds.end - ViewWindow.length(window),
  end: bounds.end,
})

const followedWindow = (previous: Framing, bounds: TimeWindow) =>
  sameRange(previous.window, previous.bounds) ? bounds : windowAtEnd(previous.window, bounds)

const frame = (bounds: TimeWindow, window: TimeRange): Framing => ({
  bounds,
  window: ViewWindow.clamp(window, bounds),
})

const reframed = (context: TimelineContext, bounds: TimeWindow): Framing =>
  frame(
    bounds,
    Option.match(context.framing, {
      onNone: () => bounds,
      onSome: (previous) => (context.following ? followedWindow(previous, bounds) : previous.window),
    }),
  )

const fitted = (bounds: TimeWindow): Framing => frame(bounds, bounds)

const earliestOriginSinceClear = (origin: Option.Option<bigint>, framing: Option.Option<Framing>) =>
  Option.match(framing, {
    onNone: () => origin,
    onSome: ({ bounds }) =>
      origin.pipe(
        Option.match({ onNone: () => bounds.start, onSome: (seen) => BigInt.min(seen, bounds.start) }),
        Option.some,
      ),
  })

const selectionAt = (order: ReadonlyArray<RowEntry>, index: number): Option.Option<Selection> => {
  const clamped = Number.clamp(index, { minimum: 0, maximum: Number.max(order.length - 1, 0) })

  return Option.map(Array.get(order, clamped), (entry) => ({ spanId: entry.node.spanId, index: clamped }))
}

const followSelection = (order: ReadonlyArray<RowEntry>, selection: Option.Option<Selection>) =>
  Option.flatMap(selection, ({ spanId, index }) =>
    Array.findFirstIndex(order, (entry) => entry.node.spanId === spanId).pipe(
      Option.match({
        onNone: () => selectionAt(order, index),
        onSome: (found) => Option.some({ spanId, index: found }),
      }),
    ),
  )

const selectedIndex = (selection: Option.Option<Selection>) =>
  Option.match(selection, { onNone: () => 0, onSome: ({ index }) => index })

const scrolled = (context: TimelineContext, order: ReadonlyArray<RowEntry>, selection: Option.Option<Selection>) =>
  scrollTopFor(context.scrollTop, selectedIndex(selection), order.length, visibleRows(context))

const detailsSubject = (selection: Option.Option<Selection>) => Option.map(selection, ({ spanId }) => spanId)

const placed = (context: TimelineContext, order: ReadonlyArray<RowEntry>, selection: Option.Option<Selection>) => ({
  selection,
  scrollTop: scrolled(context, order, selection),
  details: Equal.equals(detailsSubject(context.selection), detailsSubject(selection))
    ? context.details
    : Details.cursorAtTop,
})

const scopeIn = (tree: SpanTree.SpanTree, scope: TraceScope) =>
  Option.match(scopeRoot(scope), {
    onNone: () => scope,
    onSome: (rootId) => (Array.contains(tree.roots, rootId) ? scope : allTraces),
  })

const traceOf = (rootId: string) => TraceScope.cases.Trace.make({ rootId })

const ancestorsOf = (tree: SpanTree.SpanTree, spanId: string): ReadonlyArray<string> =>
  Option.match(
    SpanTree.find(tree, spanId).pipe(
      Option.flatMap(SpanTree.parentId),
      Option.filter((parent) => HashMap.has(tree.nodes, parent)),
    ),
    { onNone: () => [], onSome: (parent) => [parent, ...ancestorsOf(tree, parent)] },
  )

const treeSpanIn = (tree: SpanTree.SpanTree, treeSpan: Option.Option<string>) =>
  Option.filter(treeSpan, (spanId) => HashMap.has(tree.nodes, spanId))

const rootOf = (tree: SpanTree.SpanTree, spanId: string) =>
  Option.getOrElse(Array.last(ancestorsOf(tree, spanId)), () => spanId)

const automaticScope = (tree: SpanTree.SpanTree, treeSpan: Option.Option<string>): TraceScope =>
  treeSpanIn(tree, treeSpan).pipe(
    Option.map((spanId) => rootOf(tree, spanId)),
    Option.orElse(() => Array.head(tree.roots)),
    Option.match({ onNone: () => allTraces, onSome: traceOf }),
  )

const keptScope = (context: TimelineContext, tree: SpanTree.SpanTree) => {
  const kept = scopeIn(tree, context.scope)

  return !holdsChosenScope(context.held) && Option.isNone(scopeRoot(kept))
    ? automaticScope(tree, context.treeSpan)
    : kept
}

const shownScope = (context: TimelineContext, tree: SpanTree.SpanTree) =>
  context.held === "nothing" ? automaticScope(tree, context.treeSpan) : keptScope(context, tree)

const automaticSpan = (context: TimelineContext, tree: SpanTree.SpanTree, scope: TraceScope) =>
  TraceScope.match(scope, {
    AllTraces: () => Option.orElse(treeSpanIn(tree, context.treeSpan), () => Array.head(tree.roots)),
    Trace: ({ rootId }) =>
      treeSpanIn(tree, context.treeSpan).pipe(
        Option.filter((spanId) => rootOf(tree, spanId) === rootId),
        Option.getOrElse(() => rootId),
        Option.some,
      ),
  })

const automaticallySelected = (context: TimelineContext, tree: SpanTree.SpanTree, scope: TraceScope) =>
  Option.match(automaticSpan(context, tree, scope), {
    onNone: () => ({ expanded: context.expanded, selection: Option.none<Selection>() }),
    onSome: (spanId) => {
      const expanded = Array.reduce(ancestorsOf(tree, spanId), context.expanded, (shown, parent) =>
        HashSet.add(shown, parent),
      )

      const order = TimelineLayout.rowOrder(tree, scope, expanded)

      return {
        expanded,
        selection: Option.map(
          Array.findFirstIndex(order, (entry) => entry.node.spanId === spanId),
          (index) => ({ spanId, index }),
        ),
      }
    },
  })

type Reselects = (context: TimelineContext, sameScope: boolean) => boolean

const reselectsOnShow: Reselects = (context) => !holdsSpan(context.held)

const reselectsOnChange: Reselects = (context, sameScope) =>
  !holdsSpan(context.held) && (Option.isNone(context.selection) || !sameScope)

const startedAfresh = (context: TimelineContext): TimelineContext => ({
  ...context,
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

const sinceLastClear = (context: TimelineContext, tree: SpanTree.SpanTree) =>
  tree.clears === context.tree.clears ? context : startedAfresh(context)

const keptWhileHidden = (context: TimelineContext, tree: SpanTree.SpanTree, now: bigint): TimelineContext => ({
  ...sinceLastClear(context, tree),
  tree,
  now,
})

const withTree = (
  current: TimelineContext,
  tree: SpanTree.SpanTree,
  now: bigint,
  pick: (context: TimelineContext, tree: SpanTree.SpanTree) => TraceScope,
  reselects: Reselects,
): TimelineContext => {
  const context = sinceLastClear(current, tree)
  const scope = pick(context, tree)
  const sameScope = Equal.equals(scopeRoot(scope), scopeRoot(context.scope))

  const { expanded, selection } = reselects(context, sameScope)
    ? automaticallySelected(context, tree, scope)
    : {
        expanded: context.expanded,
        selection: followSelection(TimelineLayout.rowOrder(tree, scope, context.expanded), context.selection),
      }

  const order = TimelineLayout.rowOrder(tree, scope, expanded)

  const framing = Option.map(TimelineLayout.traceBounds(tree, scope, now), (bounds) =>
    sameScope ? reframed(context, bounds) : fitted(bounds),
  )

  return {
    ...context,
    tree,
    now,
    scope,
    expanded,
    framing,
    following: sameScope ? context.following : true,
    origin: earliestOriginSinceClear(context.origin, framing),
    ...placed(context, order, selection),
  }
}

const select = (context: TimelineContext, index: (order: ReadonlyArray<RowEntry>) => number) => {
  const order = orderOf(context)

  const selection = selectionAt(order, index(order))

  return {
    ...placed(context, order, selection),
    held: Option.isSome(selection) ? withSpanHeld(context.held) : context.held,
  }
}

const moveBy = (offset: number) => (context: TimelineContext) =>
  select(context, (order) =>
    Option.match(context.selection, {
      onNone: () => (offset > 0 ? 0 : order.length - 1),
      onSome: ({ index }) => index + offset,
    }),
  )

const newestRootIndex = (order: ReadonlyArray<RowEntry>) =>
  Option.getOrElse(
    Array.findLastIndex(order, (entry) => entry.depth === 0),
    () => 0,
  )

const selectedEntry = (context: TimelineContext) =>
  Option.flatMap(context.selection, ({ index }) => Array.get(orderOf(context), index))

const withExpanded = (context: TimelineContext, expanded: HashSet.HashSet<string>) => {
  const order = TimelineLayout.rowOrder(context.tree, context.scope, expanded)

  return {
    expanded,
    held: withSpanHeld(context.held),
    ...placed(context, order, followSelection(order, context.selection)),
  }
}

const expand = (context: TimelineContext) =>
  Option.match(selectedEntry(context), {
    onNone: () => undefined,
    onSome: ({ node, isExpanded }) =>
      Array.isReadonlyArrayNonEmpty(node.children) && !isExpanded
        ? { context: withExpanded(context, HashSet.add(context.expanded, node.spanId)) }
        : undefined,
  })

const parentIndex = (order: ReadonlyArray<RowEntry>, index: number, depth: number) =>
  Array.findLastIndex(Array.take(order, index), (entry) => entry.depth < depth)

const collapse = (context: TimelineContext) =>
  Option.match(Option.all({ entry: selectedEntry(context), selection: context.selection }), {
    onNone: () => undefined,
    onSome: ({ entry, selection }) => {
      if (entry.isExpanded) {
        return { context: withExpanded(context, HashSet.remove(context.expanded, entry.node.spanId)) }
      }

      return Option.match(parentIndex(orderOf(context), selection.index, entry.depth), {
        onNone: () => undefined,
        onSome: (index) => ({ context: select(context, () => index) }),
      })
    },
  })

const startOf = (node: SpanTree.SpanNode): Option.Option<bigint> =>
  SpanTree.SpanStatus.$match(SpanTree.status(node), {
    External: () => Option.none(),
    Running: ({ startTime }) => Option.some(startTime),
    LastSeen: ({ startTime }) => Option.some(startTime),
    Ended: ({ startTime }) => Option.some(startTime),
  })

const zoomFocus = (context: TimelineContext, window: TimeWindow) =>
  selectedEntry(context).pipe(
    Option.flatMap((entry) => startOf(entry.node)),
    Option.getOrElse(() => window.start + ViewWindow.length(window) / 2n),
  )

const moveWindow = (context: TimelineContext, move: (framing: Framing) => TimeWindow) =>
  Option.match(context.framing, {
    onNone: () => undefined,
    onSome: (framing) => ({
      context: { framing: Option.some(frame(framing.bounds, move(framing))), following: false },
    }),
  })

const zoom = (factor: ZoomFactor) => (context: TimelineContext) =>
  moveWindow(context, ({ bounds, window }) =>
    ViewWindow.zoom({ window, bounds, factor, focus: zoomFocus(context, window) }),
  )

const pan = (fraction: PanFraction) => (context: TimelineContext) =>
  moveWindow(context, ({ bounds, window }) => ViewWindow.pan({ window, bounds, fraction }))

const toggleFollowing = (context: TimelineContext) =>
  context.following
    ? { following: false }
    : {
        following: true,
        framing: Option.map(context.framing, (previous) =>
          frame(previous.bounds, followedWindow(previous, previous.bounds)),
        ),
      }

const fit = (context: TimelineContext) => ({
  framing: Option.map(context.framing, ({ bounds }) => fitted(bounds)),
  following: true,
})

const rootOfSelection = (context: TimelineContext) => {
  const order = orderOf(context)

  return Array.findLast(Array.take(order, selectedIndex(context.selection) + 1), (entry) => entry.depth === 0).pipe(
    Option.orElse(() => Array.findLast(order, (entry) => entry.depth === 0)),
    Option.map((entry) => entry.node.spanId),
  )
}

const narrowedScope = (context: TimelineContext): TraceScope =>
  TraceScope.match(context.scope, {
    AllTraces: () =>
      Option.match(rootOfSelection(context), {
        onNone: () => allTraces,
        onSome: (rootId) => TraceScope.cases.Trace.make({ rootId }),
      }),
    Trace: () => allTraces,
  })

const toggleScope = (context: TimelineContext) => {
  const scope = narrowedScope(context)
  const framing = Option.map(TimelineLayout.traceBounds(context.tree, scope, context.now), fitted)
  const order = TimelineLayout.rowOrder(context.tree, scope, context.expanded)

  return {
    scope,
    held: withScopeHeld(context.held),
    framing,
    following: true,
    origin: earliestOriginSinceClear(context.origin, framing),
    ...placed(context, order, followSelection(order, context.selection)),
  }
}

export const selectedTraceRoot = (context: TimelineContext): Option.Option<string> =>
  TraceScope.match(context.scope, {
    AllTraces: () =>
      Option.flatMap(context.selection, ({ index }) =>
        Array.findLast(Array.take(orderOf(context), index + 1), (entry) => entry.depth === 0).pipe(
          Option.map((entry) => entry.node.spanId),
        ),
      ),
    Trace: ({ rootId }) => Option.some(rootId),
  })

/** The selected span: it copies its span ID and reveals the source location its trace attribute names. */
export const timelineSelected = (context: TimelineContext): Option.Option<Selected> =>
  Option.flatMap(context.selection, ({ spanId }) =>
    Option.map(SpanTree.find(context.tree, spanId), (node) => ({
      copy: Option.some({ name: `the span ID of ${SpanTree.label(node)}`, text: spanId }),
      location: SpanTree.revealedLocation(node),
    })),
  )

export const originOf: {
  (bounds: TimeWindow): (context: TimelineContext) => Origin
  (context: TimelineContext, bounds: TimeWindow): Origin
} = Function.dual(2, (context: TimelineContext, bounds: TimeWindow): Origin =>
  TraceScope.match(context.scope, {
    AllTraces: () => Origin.FirstSpan({ at: Option.getOrElse(context.origin, () => bounds.start) }),
    Trace: ({ rootId }) =>
      SpanTree.find(context.tree, rootId).pipe(
        Option.flatMap(startOf),
        Option.match({
          onNone: (): Origin => Origin.FirstTimedSpan({ at: bounds.start }),
          onSome: (at): Origin => Origin.TraceRoot({ at }),
        }),
      ),
  }),
)

export const detailsOf = (context: TimelineContext): Details.DetailsView =>
  context.selection.pipe(
    Option.flatMap(({ spanId }) =>
      spanDetails(
        context.tree,
        spanId,
        context.now,
        Option.map(context.framing, ({ bounds }) => originOf(context, bounds)),
      ),
    ),
    Option.getOrElse(() => noSpanDetails),
  )

export const detailsRows = (context: TimelineContext) => detailsArea(layoutOf(context)).rows

const moveDetailsCursor = (context: TimelineContext, offset: number) => ({
  details: Details.movedCursor(context.details, detailsOf(context).full, detailsRows(context), offset),
})

export const timelineDetailsSelected = (context: TimelineContext): Option.Option<Selected> =>
  Option.map(timelineSelected(context), (selected) => ({
    ...selected,
    copy: Details.copyAtCursor(context.details, detailsOf(context).full),
  }))

const isLive = (context: TimelineContext) => TimelineLayout.isRunning(context.tree, context.scope)

const NoPayload = Schema.Struct({})

export const timelineMachine = setupEffect({
  schemas: {
    context: TimelineContext,
    events: {
      "TREE.CHANGED": Schema.Struct({ tree: SpanTree.SpanTreeSchema, now: Schema.BigInt }),
      "CLOCK.TICKED": Schema.Struct({ now: Schema.BigInt }),
      "VIEWPORT.RESIZED": Viewport,
      "CURSOR.NEXT": NoPayload,
      "CURSOR.PREV": NoPayload,
      "CURSOR.NEWEST": NoPayload,
      "ROW.EXPAND": NoPayload,
      "ROW.COLLAPSE": NoPayload,
      "WINDOW.ZOOM_IN": NoPayload,
      "WINDOW.ZOOM_OUT": NoPayload,
      "WINDOW.PAN_EARLIER": NoPayload,
      "WINDOW.PAN_LATER": NoPayload,
      "WINDOW.FIT": NoPayload,
      "FOLLOW.TOGGLE": NoPayload,
      "SCOPE.TOGGLE": NoPayload,
      "TREE.SPAN_SELECTED": Schema.Struct({ spanId: Schema.Option(Schema.String) }),
      "DETAILS.SCROLL_DOWN": NoPayload,
      "DETAILS.SCROLL_UP": NoPayload,
      "DETAILS.COPY": NoPayload,
      "PANE.SHOWN": NoPayload,
      "PANE.HIDDEN": NoPayload,
      ...selectionEvents,
    },
  },
  actions: {
    ...selectionActions(timelineSelected),
    requestDetailsCopy: selectionActions(timelineDetailsSelected).requestCopy,
  },
  actors: { treeChanges: stampedTreeChanges(TimelineLayout.layOutAhead), clockTicks },
}).createMachine({
  id: "timeline",
  context: {
    tree: SpanTree.empty,
    scope: allTraces,
    held: "nothing",
    treeSpan: Option.none(),
    expanded: HashSet.empty(),
    selection: Option.none(),
    framing: Option.none(),
    following: true,
    now: 0n,
    origin: Option.none(),
    scrollTop: 0,
    body: { columns: 0, rows: 0 },
    details: Details.cursorAtTop,
  },
  invoke: { src: "treeChanges" },
  on: {
    "VIEWPORT.RESIZED": ({ context, event }) => {
      const resized = { ...context, body: event }

      return { context: { body: event, scrollTop: scrolled(resized, orderOf(resized), resized.selection) } }
    },
    "TREE.SPAN_SELECTED": ({ event }) => ({ context: { treeSpan: event.spanId } }),
    "CURSOR.NEXT": ({ context }) => ({ context: moveBy(1)(context) }),
    "CURSOR.PREV": ({ context }) => ({ context: moveBy(-1)(context) }),
    "CURSOR.NEWEST": ({ context }) => ({ context: select(context, newestRootIndex) }),
    "ROW.EXPAND": ({ context }) => expand(context),
    "ROW.COLLAPSE": ({ context }) => collapse(context),
    "WINDOW.ZOOM_IN": ({ context }) => zoom(zoomIn)(context),
    "WINDOW.ZOOM_OUT": ({ context }) => zoom(zoomOut)(context),
    "WINDOW.PAN_EARLIER": ({ context }) => pan(panEarlier)(context),
    "WINDOW.PAN_LATER": ({ context }) => pan(panLater)(context),
    "WINDOW.FIT": ({ context }) => ({ context: fit(context) }),
    "FOLLOW.TOGGLE": ({ context }) => ({ context: toggleFollowing(context) }),
    "SCOPE.TOGGLE": ({ context }) => ({ context: toggleScope(context) }),
    "DETAILS.SCROLL_DOWN": ({ context }) => ({ context: moveDetailsCursor(context, 1) }),
    "DETAILS.SCROLL_UP": ({ context }) => ({ context: moveDetailsCursor(context, -1) }),
    "DETAILS.COPY": (args, enq) => enq(args.actions.requestDetailsCopy, args),
    "VALUE.COPY": (args, enq) => enq(args.actions.requestCopy, args),
    "LOCATION.REVEAL": (args, enq) => enq(args.actions.requestReveal, args),
  },
  initial: "hidden",
  states: {
    hidden: {
      on: {
        "TREE.CHANGED": ({ context, event }) => ({ context: keptWhileHidden(context, event.tree, event.now) }),
        "PANE.SHOWN": ({ context }) => ({
          target: "shown",
          context: withTree(context, context.tree, context.now, shownScope, reselectsOnShow),
        }),
      },
    },
    shown: {
      on: {
        "TREE.CHANGED": ({ context, event }) => ({
          context: withTree(context, event.tree, event.now, keptScope, reselectsOnChange),
        }),
        "PANE.HIDDEN": { target: "hidden" },
      },
      initial: "still",
      states: {
        still: {
          always: ({ context }) => (isLive(context) ? { target: "ticking" } : undefined),
        },
        ticking: {
          invoke: { src: "clockTicks" },
          on: {
            "CLOCK.TICKED": ({ context, event }) => ({
              context: {
                now: event.now,
                framing: Option.map(TimelineLayout.traceBounds(context.tree, context.scope, event.now), (bounds) =>
                  reframed(context, bounds),
                ),
              },
            }),
          },
          always: ({ context }) => (isLive(context) ? undefined : { target: "still" }),
        },
      },
    },
  },
})

export type TimelineEvent = EventFromLogic<typeof timelineMachine>
