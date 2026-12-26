import * as Array from "effect/Array"
import * as Equal from "effect/Equal"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import type { EventFromLogic } from "xstate"

import { scrollTopFor, Viewport } from "@efftui/app/scroll.ts"
import { selectionActions, selectionEvents } from "@efftui/commands/CommandRequests.ts"
import type { Selected } from "@efftui/commands/selection.ts"
import { clockTicks, stampedTreeChanges } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { scopeRoot, TraceScope } from "@efftui/tracer/TraceScope.ts"
import * as Details from "@efftui/ui/details.ts"
import { detailsArea, flameRows, inside, split } from "@efftui/ui/layout-budget.ts"
import { setupEffect } from "@xstate/effect"

import * as FlameGraph from "./FlameGraph.ts"
import type { NamePath } from "./FlameGraph.ts"
import * as FlameLayout from "./FlameLayout.ts"
import { flameDetails } from "./details.ts"

const FlameContext = Schema.Struct({
  tree: SpanTree.SpanTreeSchema,
  now: Schema.BigInt,
  scope: TraceScope,
  waterfallTrace: Schema.Option(Schema.String),
  selected: Schema.Array(Schema.String),
  zoom: Schema.Array(Schema.String),
  rowOffset: Schema.Int,
  body: Viewport,
  detailsFor: Schema.Struct({ scope: TraceScope, path: Schema.Array(Schema.String) }),
  detailsTop: Schema.Int,
})

export type FlameContext = typeof FlameContext.Type

const allTraces = TraceScope.cases.AllTraces.make({})

export const graphOf = (context: FlameContext) => FlameGraph.flameGraph(context.tree, context.scope, context.now)

export const layoutOf = (context: FlameContext) => split(context.body, "flame")

export const frameOf = (context: FlameContext): FlameLayout.FlameFrame => {
  const layout = layoutOf(context)

  return { root: graphOf(context).root, zoom: context.zoom, width: inside(layout.main, layout.roomy).columns }
}

const onZoomPath = (selected: NamePath, zoom: NamePath) =>
  FlameGraph.startsWith(zoom, selected) || FlameGraph.startsWith(selected, zoom)

export const rowCount: {
  (zoom: NamePath): (root: FlameGraph.FlameNode) => number
  (root: FlameGraph.FlameNode, zoom: NamePath): number
} = Function.dual(
  2,
  (root: FlameGraph.FlameNode, zoom: NamePath): number =>
    zoom.length +
    Option.match(FlameGraph.nodeAt(root, zoom), {
      onNone: () => 1,
      onSome: FlameGraph.height,
    }),
)

export const graphRows = (context: FlameContext) =>
  flameRows(layoutOf(context), rowCount(graphOf(context).root, context.zoom))

const detailsSubject = (context: FlameContext) => ({ scope: context.scope, path: context.selected })

const sameSubject = (a: FlameContext["detailsFor"], b: FlameContext["detailsFor"]) =>
  Equal.equals(scopeRoot(a.scope), scopeRoot(b.scope)) && FlameGraph.samePath(a.path, b.path)

const fittedToGraph = (context: FlameContext): FlameContext => {
  const { root } = graphOf(context)
  const zoom = FlameGraph.longestExistingPrefix(root, context.zoom)
  const existing = FlameGraph.longestExistingPrefix(root, context.selected)
  const selected = onZoomPath(existing, zoom) ? existing : zoom
  const fitted = { ...context, zoom, selected }
  const subject = detailsSubject(fitted)

  return {
    ...fitted,
    rowOffset: scrollTopFor(context.rowOffset, selected.length, rowCount(root, zoom), graphRows(fitted).depths),
    detailsFor: subject,
    detailsTop: sameSubject(context.detailsFor, subject) ? context.detailsTop : 0,
  }
}

const startedAfresh = (context: FlameContext): FlameContext => ({
  ...context,
  scope: allTraces,
  selected: [],
  zoom: [],
  rowOffset: 0,
})

const sinceLastClear = (context: FlameContext, tree: SpanTree.SpanTree) =>
  tree.clears === context.tree.clears ? context : startedAfresh(context)

const moved = (context: FlameContext, target: (frame: FlameLayout.FlameFrame) => Option.Option<NamePath>) =>
  Option.match(target(frameOf(context)), {
    onNone: () => undefined,
    onSome: (selected) => ({ context: fittedToGraph({ ...context, selected }) }),
  })

export const rootLabel: {
  (rootId: string): (tree: SpanTree.SpanTree) => string
  (tree: SpanTree.SpanTree, rootId: string): string
} = Function.dual(2, (tree: SpanTree.SpanTree, rootId: string): string =>
  SpanTree.find(tree, rootId).pipe(
    Option.map(SpanTree.label),
    Option.getOrElse(() => rootId),
  ),
)

const traceToShow = (context: FlameContext) =>
  context.waterfallTrace.pipe(
    Option.filter((rootId) => Array.contains(context.tree.roots, rootId)),
    Option.orElse(() => Array.head(context.tree.roots)),
  )

const intoTrace = (path: NamePath, rootName: string) =>
  Option.match(Array.head(path), {
    onNone: () => [],
    onSome: (first) => (first === rootName ? Array.drop(path, 1) : []),
  })

const outOfTrace = (context: FlameContext, rootId: string): FlameContext => {
  const rootName = rootLabel(context.tree, rootId)

  return {
    ...context,
    scope: allTraces,
    selected: [rootName, ...context.selected],
    zoom: Array.isReadonlyArrayEmpty(context.zoom) ? [] : [rootName, ...context.zoom],
  }
}

const outOfEvictedTrace = (context: FlameContext, tree: SpanTree.SpanTree): FlameContext =>
  TraceScope.match(context.scope, {
    AllTraces: () => context,
    Trace: ({ rootId }) => (Array.contains(tree.roots, rootId) ? context : outOfTrace(context, rootId)),
  })

const withTree = (context: FlameContext, tree: SpanTree.SpanTree, now: bigint): FlameContext => ({
  ...outOfEvictedTrace(sinceLastClear(context, tree), tree),
  tree,
  now,
})

const toggleScope = (context: FlameContext) =>
  TraceScope.match(context.scope, {
    AllTraces: () =>
      Option.match(traceToShow(context), {
        onNone: () => undefined,
        onSome: (rootId) => {
          const rootName = rootLabel(context.tree, rootId)

          return {
            context: fittedToGraph({
              ...context,
              scope: TraceScope.cases.Trace.make({ rootId }),
              selected: intoTrace(context.selected, rootName),
              zoom: intoTrace(context.zoom, rootName),
            }),
          }
        },
      }),
    Trace: ({ rootId }) => ({ context: fittedToGraph(outOfTrace(context, rootId)) }),
  })

const selectedPathText = (context: FlameContext) => Array.join([graphOf(context).root.name, ...context.selected], " › ")

const selectedName = (context: FlameContext) =>
  Option.getOrElse(Array.last(context.selected), () => graphOf(context).root.name)

export const flameSelected = (context: FlameContext): Option.Option<Selected> =>
  Option.some({
    copy: Option.some({ name: `the name path of ${selectedName(context)}`, text: selectedPathText(context) }),
    location: Result.fail(
      `${selectedName(context)} stands for every span on its name path, so it has no one source location`,
    ),
  })

export const detailsOf = (context: FlameContext) =>
  flameDetails(
    context.tree,
    context.scope,
    graphOf(context).root,
    context.selected,
    detailsArea(layoutOf(context)).columns,
  )

export const detailsRows = (context: FlameContext) => detailsArea(layoutOf(context)).rows

const scrollDetails = (context: FlameContext, by: number) => ({
  detailsTop: Details.shownOffset(context.detailsTop + by, detailsOf(context).full.length, detailsRows(context)),
})

const isLive = (context: FlameContext) => !graphOf(context).settled

const NoPayload = Schema.Struct({})

export const flameMachine = setupEffect({
  schemas: {
    context: FlameContext,
    events: {
      "TREE.CHANGED": Schema.Struct({ tree: SpanTree.SpanTreeSchema, now: Schema.BigInt }),
      "CLOCK.TICKED": Schema.Struct({ now: Schema.BigInt }),
      "VIEWPORT.RESIZED": Viewport,
      "WATERFALL.TRACE_SELECTED": Schema.Struct({ rootId: Schema.Option(Schema.String) }),
      "BOX.CHILD": NoPayload,
      "BOX.PARENT": NoPayload,
      "BOX.PREVIOUS": NoPayload,
      "BOX.NEXT": NoPayload,
      "ZOOM.IN": NoPayload,
      "ZOOM.RESET": NoPayload,
      "SCOPE.TOGGLE": NoPayload,
      "DETAILS.SCROLL_DOWN": NoPayload,
      "DETAILS.SCROLL_UP": NoPayload,
      "PANE.SHOWN": NoPayload,
      "PANE.HIDDEN": NoPayload,
      ...selectionEvents,
    },
  },
  actions: selectionActions(flameSelected),
  actors: { treeChanges: stampedTreeChanges(), clockTicks },
}).createMachine({
  id: "flame",
  context: {
    tree: SpanTree.empty,
    now: 0n,
    scope: allTraces,
    waterfallTrace: Option.none(),
    selected: [],
    zoom: [],
    rowOffset: 0,
    body: { columns: 0, rows: 0 },
    detailsFor: { scope: allTraces, path: [] },
    detailsTop: 0,
  },
  invoke: { src: "treeChanges" },
  on: {
    "VIEWPORT.RESIZED": ({ context, event }) => ({ context: fittedToGraph({ ...context, body: event }) }),
    "WATERFALL.TRACE_SELECTED": ({ event }) => ({ context: { waterfallTrace: event.rootId } }),
    "BOX.CHILD": ({ context }) => moved(context, (frame) => FlameLayout.widestChild(frame, context.selected)),
    "BOX.PARENT": ({ context }) => moved(context, () => FlameLayout.parentOf(context.selected)),
    "BOX.PREVIOUS": ({ context }) => moved(context, (frame) => FlameLayout.rowNeighbor(frame, context.selected, -1)),
    "BOX.NEXT": ({ context }) => moved(context, (frame) => FlameLayout.rowNeighbor(frame, context.selected, 1)),
    "ZOOM.IN": ({ context }) => ({ context: fittedToGraph({ ...context, zoom: context.selected }) }),
    "ZOOM.RESET": ({ context }) => ({ context: fittedToGraph({ ...context, zoom: [] }) }),
    "SCOPE.TOGGLE": ({ context }) => toggleScope(context),
    "DETAILS.SCROLL_DOWN": ({ context }) => ({ context: scrollDetails(context, 1) }),
    "DETAILS.SCROLL_UP": ({ context }) => ({ context: scrollDetails(context, -1) }),
    "VALUE.COPY": (args, enq) => enq(args.actions.requestCopy, args),
    "LOCATION.REVEAL": (args, enq) => enq(args.actions.requestReveal, args),
  },
  initial: "hidden",
  states: {
    hidden: {
      on: {
        "TREE.CHANGED": ({ context, event }) => ({ context: withTree(context, event.tree, event.now) }),
        "PANE.SHOWN": ({ context }) => ({ target: "shown", context: fittedToGraph(context) }),
      },
    },
    shown: {
      on: {
        "TREE.CHANGED": ({ context, event }) => ({ context: fittedToGraph(withTree(context, event.tree, event.now)) }),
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
            "CLOCK.TICKED": ({ context, event }) => ({ context: fittedToGraph({ ...context, now: event.now }) }),
          },
          always: ({ context }) => (isLive(context) ? undefined : { target: "still" }),
        },
      },
    },
  },
})

export type FlameEvent = EventFromLogic<typeof flameMachine>
