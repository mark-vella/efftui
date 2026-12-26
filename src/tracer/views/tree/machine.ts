import * as Array from "effect/Array"
import * as Equal from "effect/Equal"
import * as HashSet from "effect/HashSet"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { EventFromLogic } from "xstate"

import { scrollTopFor, Viewport } from "@efftui/app/scroll.ts"
import { reportSessionFailure, selectionActions, selectionEvents } from "@efftui/commands/CommandRequests.ts"
import type { Selected } from "@efftui/commands/selection.ts"
import { clockTicks, SpanStore, stampedTreeChanges } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { noSpanDetails, spanDetails } from "@efftui/tracer/details.ts"
import * as Details from "@efftui/ui/details.ts"
import { detailsArea, split, tableRows } from "@efftui/ui/layout-budget.ts"
import { createEffectLogic, setupEffect } from "@xstate/effect"

import { tracerRows } from "./rows.ts"
import type { TracerRow } from "./rows.ts"

const resetStore = createEffectLogic(SpanStore.use((store) => store.reset).pipe(reportSessionFailure))

const Cursor = Schema.TaggedUnion({
  FollowingNewest: {},
  OnSpan: { spanId: Schema.String, index: Schema.Int },
})

type Cursor = typeof Cursor.Type

const TracerContext = Schema.Struct({
  tree: SpanTree.SpanTreeSchema,
  expanded: Schema.HashSet(Schema.String),
  cursor: Cursor,
  scrollTop: Schema.Int,
  body: Viewport,
  now: Schema.BigInt,
  details: Details.LineCursor,
})

export type TracerContext = typeof TracerContext.Type

const followingNewest = Cursor.cases.FollowingNewest.make({})

const onSpan = (spanId: string, index: number) => Cursor.cases.OnSpan.make({ spanId, index })

export const cursorIndex = Cursor.match({ FollowingNewest: () => 0, OnSpan: ({ index }) => index })

export const rowsOf = (context: TracerContext) => tracerRows(context.tree, context.expanded)

export const layoutOf = (context: TracerContext) => split(context.body, "row")

export const visibleRows = (context: TracerContext) => tableRows(layoutOf(context))

export const selectedRow = (context: TracerContext, rows: ReadonlyArray<TracerRow> = rowsOf(context)) =>
  Array.get(rows, cursorIndex(context.cursor))

export const selectedSpanId = (context: TracerContext) => Option.map(selectedRow(context), (row) => row.spanId)

const cursorAt = (rows: ReadonlyArray<TracerRow>, index: number): Cursor => {
  const clamped = Number.clamp(index, { minimum: 0, maximum: Number.max(rows.length - 1, 0) })

  return Option.match(Array.get(rows, clamped), {
    onNone: () => followingNewest,
    onSome: (row) => onSpan(row.spanId, clamped),
  })
}

const followCursor = (rows: ReadonlyArray<TracerRow>, cursor: Cursor): Cursor =>
  Cursor.match(cursor, {
    FollowingNewest: () => followingNewest,
    OnSpan: ({ spanId, index }) =>
      Array.findFirstIndex(rows, (row) => row.spanId === spanId).pipe(
        Option.match({
          onNone: () => cursorAt(rows, index),
          onSome: (found) => onSpan(spanId, found),
        }),
      ),
  })

const settled = (before: TracerContext, after: TracerContext) => {
  const rows = rowsOf(after)
  const sameSpan = Equal.equals(selectedSpanId(before), selectedSpanId(after))

  return {
    ...after,
    scrollTop: scrollTopFor(after.scrollTop, cursorIndex(after.cursor), rows.length, visibleRows(after)),
    details: sameSpan ? after.details : Details.cursorAtTop,
  }
}

const isExpandedRow = (rows: ReadonlyArray<TracerRow>, index: number) =>
  Option.exists(Array.get(rows, index), (row) => row.expansion === "expanded")

const followingAtTop = (rows: ReadonlyArray<TracerRow>, from: Cursor, to: Cursor) =>
  cursorIndex(to) === 0 && (cursorIndex(from) === 0 || !isExpandedRow(rows, 0)) ? followingNewest : to

const moveCursor = (context: TracerContext, offset: number) => {
  const rows = rowsOf(context)
  const cursor = followingAtTop(rows, context.cursor, cursorAt(rows, cursorIndex(context.cursor) + offset))

  return { context: settled(context, { ...context, cursor }) }
}

const withExpanded = (context: TracerContext, expanded: HashSet.HashSet<string>) => {
  const moved = { ...context, expanded }

  return { context: settled(context, { ...moved, cursor: followCursor(rowsOf(moved), context.cursor) }) }
}

const toParent = (context: TracerContext, rows: ReadonlyArray<TracerRow>, row: TracerRow) =>
  Array.findLastIndex(Array.take(rows, cursorIndex(context.cursor)), (candidate) => candidate.depth < row.depth).pipe(
    Option.match({
      onNone: () => undefined,
      onSome: (index) => ({ context: settled(context, { ...context, cursor: cursorAt(rows, index) }) }),
    }),
  )

const expand = (context: TracerContext, row: TracerRow) =>
  row.expansion === "collapsed" ? withExpanded(context, HashSet.add(context.expanded, row.spanId)) : undefined

const collapse = (context: TracerContext, row: TracerRow) =>
  row.expansion === "expanded" ? withExpanded(context, HashSet.remove(context.expanded, row.spanId)) : undefined

const onCursorRow = <A>(
  context: TracerContext,
  f: (anchored: TracerContext, row: TracerRow, rows: ReadonlyArray<TracerRow>) => A,
) => {
  const rows = rowsOf(context)
  const index = cursorIndex(context.cursor)

  return Option.match(Array.get(rows, index), {
    onNone: () => undefined,
    onSome: (row) => f({ ...context, cursor: onSpan(row.spanId, index) }, row, rows),
  })
}

export const detailsOf = (context: TracerContext) =>
  Option.getOrElse(
    Option.flatMap(selectedSpanId(context), (spanId) => spanDetails(context.tree, spanId, context.now)),
    () => noSpanDetails,
  )

export const detailsRows = (context: TracerContext) => detailsArea(layoutOf(context)).rows

const moveDetailsCursor = (context: TracerContext, offset: number) => ({
  context: { details: Details.movedCursor(context.details, detailsOf(context).full, detailsRows(context), offset) },
})

export const tracerSelected = (context: TracerContext): Option.Option<Selected> =>
  Option.flatMap(selectedRow(context), (row) =>
    Option.map(SpanTree.find(context.tree, row.spanId), (node) => ({
      copy: Option.some({ name: `the span ID of ${SpanTree.label(node)}`, text: row.spanId }),
      location: SpanTree.revealedLocation(node),
    })),
  )

export const tracerDetailsSelected = (context: TracerContext): Option.Option<Selected> =>
  Option.map(tracerSelected(context), (selected) => ({
    ...selected,
    copy: Details.copyAtCursor(context.details, detailsOf(context).full),
  }))

const isTicking = (context: TracerContext) => {
  const rows = rowsOf(context)
  const shown = Array.take(Array.drop(rows, context.scrollTop), visibleRows(context))

  return Array.some(shown, (row) => SpanTree.SpanStatus.$is("Running")(row.status))
}

const NoPayload = Schema.Struct({})

const detailsCopy = selectionActions(tracerDetailsSelected)

export const tracerMachine = setupEffect({
  schemas: {
    context: TracerContext,
    events: {
      "TREE.CHANGED": Schema.Struct({ tree: SpanTree.SpanTreeSchema, now: Schema.BigInt }),
      "CLOCK.TICKED": Schema.Struct({ now: Schema.BigInt }),
      "VIEWPORT.RESIZED": Viewport,
      "CURSOR.NEXT": NoPayload,
      "CURSOR.PREV": NoPayload,
      "CURSOR.NEWEST": NoPayload,
      "ROW.EXPAND": NoPayload,
      "ROW.COLLAPSE": NoPayload,
      "ROW.TOGGLE": NoPayload,
      "DETAILS.SCROLL_DOWN": NoPayload,
      "DETAILS.SCROLL_UP": NoPayload,
      "DETAILS.COPY": NoPayload,
      "TRACER.RESET": NoPayload,
      "PANE.SHOWN": NoPayload,
      "PANE.HIDDEN": NoPayload,
      ...selectionEvents,
    },
  },
  actions: { ...selectionActions(tracerSelected), requestDetailsCopy: detailsCopy.requestCopy },
  actors: { treeChanges: stampedTreeChanges(), resetStore, clockTicks },
}).createMachine({
  id: "tracer",
  context: {
    tree: SpanTree.empty,
    expanded: HashSet.empty(),
    cursor: followingNewest,
    scrollTop: 0,
    body: { columns: 0, rows: 0 },
    now: 0n,
    details: Details.cursorAtTop,
  },
  invoke: { src: "treeChanges" },
  on: {
    "TREE.CHANGED": ({ context, event }) => {
      const changed = { ...context, tree: event.tree, now: event.now }

      return { context: settled(context, { ...changed, cursor: followCursor(rowsOf(changed), context.cursor) }) }
    },
    "VIEWPORT.RESIZED": ({ context, event }) => ({ context: settled(context, { ...context, body: event }) }),
    "CURSOR.NEXT": ({ context }) => moveCursor(context, 1),
    "CURSOR.PREV": ({ context }) => moveCursor(context, -1),
    "CURSOR.NEWEST": ({ context }) => ({ context: settled(context, { ...context, cursor: followingNewest }) }),
    "ROW.EXPAND": ({ context }) => onCursorRow(context, (anchored, row) => expand(anchored, row)),
    "ROW.COLLAPSE": ({ context }) =>
      onCursorRow(context, (anchored, row, rows) => collapse(anchored, row) ?? toParent(anchored, rows, row)),
    "ROW.TOGGLE": ({ context }) =>
      onCursorRow(context, (anchored, row) => expand(anchored, row) ?? collapse(anchored, row)),
    "DETAILS.SCROLL_DOWN": ({ context }) => moveDetailsCursor(context, 1),
    "DETAILS.SCROLL_UP": ({ context }) => moveDetailsCursor(context, -1),
    "DETAILS.COPY": (args, enq) => enq(args.actions.requestDetailsCopy, args),
    "VALUE.COPY": (args, enq) => enq(args.actions.requestCopy, args),
    "LOCATION.REVEAL": (args, enq) => enq(args.actions.requestReveal, args),
  },
  type: "parallel",
  states: {
    store: {
      initial: "idle",
      states: {
        idle: {
          on: {
            "TRACER.RESET": {
              target: "resetting",
              context: {
                expanded: HashSet.empty(),
                cursor: followingNewest,
                scrollTop: 0,
                details: Details.cursorAtTop,
              },
            },
          },
        },
        resetting: {
          invoke: { src: "resetStore", onDone: { target: "idle" }, onError: { target: "idle" } },
        },
      },
    },
    pane: {
      initial: "hidden",
      states: {
        hidden: {
          on: { "PANE.SHOWN": { target: "shown" } },
        },
        shown: {
          on: { "PANE.HIDDEN": { target: "hidden" } },
          initial: "still",
          states: {
            still: {
              always: ({ context }) => (isTicking(context) ? { target: "ticking" } : undefined),
            },
            ticking: {
              invoke: { src: "clockTicks" },
              on: {
                "CLOCK.TICKED": ({ event }) => ({ context: { now: event.now } }),
              },
              always: ({ context }) => (isTicking(context) ? undefined : { target: "still" }),
            },
          },
        },
      },
    },
  },
})

export type TracerEvent = EventFromLogic<typeof tracerMachine>
