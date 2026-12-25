import * as Array from "effect/Array"
import * as Equal from "effect/Equal"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import type { EventFromLogic } from "xstate"

import { scrollTopFor, Viewport } from "@efftui/app/scroll.ts"
import { selectionActions, selectionEvents } from "@efftui/commands/CommandRequests.ts"
import type { Selected } from "@efftui/commands/selection.ts"
import * as OperationStats from "@efftui/tracer/OperationStats.ts"
import type { Operation } from "@efftui/tracer/OperationStats.ts"
import { treeChanges } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import * as Details from "@efftui/ui/details.ts"
import { detailsArea, inside, split, tableRows } from "@efftui/ui/layout-budget.ts"
import { setupEffect } from "@xstate/effect"

import * as OperationsTable from "./OperationsTable.ts"
import { Sort } from "./OperationsTable.ts"
import { noOperationDetails, operationDetails } from "./details.ts"

const Cursor = Schema.TaggedUnion({
  AtTop: {},
  OnOperation: { name: Schema.String, index: Schema.Int },
})

type Cursor = typeof Cursor.Type

const cursorAtTop = Cursor.cases.AtTop.make({})

const OperationsContext = Schema.Struct({
  tree: SpanTree.SpanTreeSchema,
  sort: Sort,
  cursor: Cursor,
  scrollTop: Schema.Int,
  body: Viewport,
  detailsScroll: Schema.Int,
})

export type OperationsContext = typeof OperationsContext.Type

export const rowsOf = (context: OperationsContext) =>
  OperationsTable.sorted(OperationStats.operations(context.tree))(context.sort)

export const splitOf = (context: OperationsContext) => split(context.body, "row")

export const layoutOf = (context: OperationsContext) => {
  const layout = splitOf(context)

  return OperationsTable.tableLayout({
    width: inside(layout.main, layout.roomy).columns,
    widestName: OperationsTable.longestName(OperationStats.operations(context.tree)),
  })
}

export const visibleRows = (context: OperationsContext) => tableRows(splitOf(context))

export const detailsRows = (context: OperationsContext) => detailsArea(splitOf(context)).rows

export const cursorIndex = Cursor.match({
  AtTop: () => 0,
  OnOperation: ({ index }) => index,
})

const cursorAt = (rows: ReadonlyArray<Operation>, index: number): Cursor => {
  const clamped = Number.clamp(index, { minimum: 0, maximum: Number.max(rows.length - 1, 0) })

  return Option.match(Array.get(rows, clamped), {
    onNone: () => cursorAtTop,
    onSome: ({ name }) => Cursor.cases.OnOperation.make({ name, index: clamped }),
  })
}

const followCursor = (rows: ReadonlyArray<Operation>, cursor: Cursor) =>
  Cursor.match(cursor, {
    AtTop: () => cursorAtTop,
    OnOperation: ({ name, index }) =>
      Array.findFirstIndex(rows, (row) => row.name === name).pipe(
        Option.match({
          onNone: () => cursorAt(rows, index),
          onSome: (found) => Cursor.cases.OnOperation.make({ name, index: found }),
        }),
      ),
  })

export const selectedOperation = (context: OperationsContext) => Array.get(rowsOf(context), cursorIndex(context.cursor))

const selectedName = (context: OperationsContext) =>
  Cursor.match(context.cursor, {
    AtTop: () => Option.map(selectedOperation(context), ({ name }) => name),
    OnOperation: ({ name }) => Option.some(name),
  })

const keptDetailsScroll = (before: OperationsContext, after: OperationsContext) =>
  Equal.equals(selectedName(before), selectedName(after)) ? after.detailsScroll : 0

const placed = (before: OperationsContext, after: OperationsContext, cursor: Cursor) => ({
  cursor,
  scrollTop: scrollTopFor(after.scrollTop, cursorIndex(cursor), rowsOf(after).length, visibleRows(after)),
  detailsScroll: keptDetailsScroll(before, { ...after, cursor }),
})

const followed = (before: OperationsContext, after: OperationsContext) =>
  placed(before, after, followCursor(rowsOf(after), after.cursor))

const moveBy = (offset: number) => (context: OperationsContext) =>
  placed(context, context, cursorAt(rowsOf(context), cursorIndex(context.cursor) + offset))

const sortedBy = (context: OperationsContext, sort: Sort) => ({ sort, ...followed(context, { ...context, sort }) })

export const detailsOf = (context: OperationsContext) =>
  Option.match(selectedOperation(context), { onNone: () => noOperationDetails, onSome: operationDetails })

const scrollDetails = (context: OperationsContext, by: number) =>
  Details.shownOffset(context.detailsScroll + by, detailsOf(context).full.length, detailsRows(context))

export const operationsSelected = (context: OperationsContext): Option.Option<Selected> =>
  Option.map(selectedOperation(context), (operation) => ({
    copy: Option.some({ name: `the ${operation.name} row`, text: OperationsTable.rowText(operation) }),
    location: Result.fail(`${operation.name} stands for every span of that name, so it has no one source location`),
  }))

const NoPayload = Schema.Struct({})

export const operationsMachine = setupEffect({
  schemas: {
    context: OperationsContext,
    events: {
      "TREE.CHANGED": Schema.Struct({ tree: SpanTree.SpanTreeSchema }),
      "VIEWPORT.RESIZED": Viewport,
      "CURSOR.NEXT": NoPayload,
      "CURSOR.PREV": NoPayload,
      "CURSOR.TOP": NoPayload,
      "SORT.NEXT": NoPayload,
      "SORT.REVERSE": NoPayload,
      "DETAILS.SCROLL_DOWN": NoPayload,
      "DETAILS.SCROLL_UP": NoPayload,
      "PANE.SHOWN": NoPayload,
      "PANE.HIDDEN": NoPayload,
      ...selectionEvents,
    },
  },
  actions: selectionActions(operationsSelected),
  actors: { treeChanges: treeChanges(OperationStats.warmSubtreeStats) },
}).createMachine({
  id: "operations",
  context: {
    tree: SpanTree.empty,
    sort: OperationsTable.defaultSort,
    cursor: cursorAtTop,
    scrollTop: 0,
    body: { columns: 0, rows: 0 },
    detailsScroll: 0,
  },
  invoke: { src: "treeChanges" },
  on: {
    "VIEWPORT.RESIZED": ({ context, event }) => ({
      context: { body: event, ...followed(context, { ...context, body: event }) },
    }),
    "CURSOR.NEXT": ({ context }) => ({ context: moveBy(1)(context) }),
    "CURSOR.PREV": ({ context }) => ({ context: moveBy(-1)(context) }),
    "CURSOR.TOP": ({ context }) => ({ context: placed(context, context, cursorAtTop) }),
    "DETAILS.SCROLL_DOWN": ({ context }) => ({ context: { detailsScroll: scrollDetails(context, 1) } }),
    "DETAILS.SCROLL_UP": ({ context }) => ({ context: { detailsScroll: scrollDetails(context, -1) } }),
    "SORT.NEXT": ({ context }) => ({
      context: sortedBy(context, OperationsTable.nextSort(context.sort, layoutOf(context))),
    }),
    "SORT.REVERSE": ({ context }) => ({ context: sortedBy(context, OperationsTable.reversed(context.sort)) }),
    "VALUE.COPY": (args, enq) => enq(args.actions.requestCopy, args),
    "LOCATION.REVEAL": (args, enq) => enq(args.actions.requestReveal, args),
  },
  initial: "hidden",
  states: {
    hidden: {
      on: {
        "TREE.CHANGED": ({ context, event }) => ({
          context: { tree: event.tree, detailsScroll: keptDetailsScroll(context, { ...context, tree: event.tree }) },
        }),
        "PANE.SHOWN": ({ context }) => ({ target: "shown", context: followed(context, context) }),
      },
    },
    shown: {
      on: {
        "TREE.CHANGED": ({ context, event }) => ({
          context: { tree: event.tree, ...followed(context, { ...context, tree: event.tree }) },
        }),
        "PANE.HIDDEN": { target: "hidden" },
      },
    },
  },
})

export type OperationsEvent = EventFromLogic<typeof operationsMachine>
