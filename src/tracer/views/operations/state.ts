import * as Array from "effect/Array"
import * as Equal from "effect/Equal"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { scrollTopFor, Viewport } from "@efftui/app/scroll.ts"
import type { Selected } from "@efftui/commands/selection.ts"
import * as OperationStats from "@efftui/tracer/OperationStats.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import * as Details from "@efftui/ui/details.ts"
import * as LayoutBudget from "@efftui/ui/layout-budget.ts"

import * as OperationsTable from "./OperationsTable.ts"
import { noOperationDetails, operationDetails } from "./details.ts"

type Cursor = typeof Cursor.Type

const Cursor = Schema.TaggedUnion({
  AtTop: {},
  OnOperation: { name: Schema.String, index: Schema.Int },
})

const cursorAtTop = Cursor.cases.AtTop.make({})

export type OperationsState = typeof OperationsState.Type

export const OperationsState = Schema.Struct({
  tree: SpanTree.SpanTreeSchema,
  sort: OperationsTable.Sort,
  cursor: Cursor,
  scrollTop: Schema.Int,
  body: Viewport,
  detailsScroll: Schema.Int,
})

export const initialState: OperationsState = {
  tree: SpanTree.empty,
  sort: OperationsTable.defaultSort,
  cursor: cursorAtTop,
  scrollTop: 0,
  body: { columns: 0, rows: 0 },
  detailsScroll: 0,
}

export const rowsOf = (state: OperationsState) =>
  Function.pipe(state.sort, OperationsTable.sorted(OperationStats.operations(state.tree)))

export const splitOf = (state: OperationsState) => LayoutBudget.split(state.body, "row")

const layoutFor: (
  operations: ReadonlyArray<OperationStats.Operation>,
) => (body: Viewport) => OperationsTable.TableLayout = Function.memoize((operations) =>
  Function.memoize((body) => {
    const { main, roomy } = LayoutBudget.split(body, "row")

    return OperationsTable.tableLayout({
      width: LayoutBudget.inside(main, roomy).columns,
      widestName: OperationsTable.longestName(operations),
    })
  }),
)

/** The table's columns; the same tree and body return the same layout, so the view can reuse the rows drawn with it. */
export const layoutOf = (state: OperationsState) =>
  Function.pipe(state.body, layoutFor(OperationStats.operations(state.tree)))

export const visibleRows = Function.flow(splitOf, LayoutBudget.tableRows)

export const detailsRows = (state: OperationsState) => LayoutBudget.detailsArea(splitOf(state)).rows

export const cursorIndex = Cursor.match({
  AtTop: () => 0,
  OnOperation: (at) => at.index,
})

const cursorAt = (rows: ReadonlyArray<OperationStats.Operation>, index: number): Cursor => {
  const clamped = Number.clamp(index, { minimum: 0, maximum: Number.max(rows.length - 1, 0) })

  return Option.match(Array.get(rows, clamped), {
    onNone: () => cursorAtTop,
    onSome: (operation) => Cursor.cases.OnOperation.make({ name: operation.name, index: clamped }),
  })
}

const followCursor = (rows: ReadonlyArray<OperationStats.Operation>, cursor: Cursor) =>
  Cursor.match(cursor, {
    AtTop: () => cursorAtTop,
    OnOperation: (at) =>
      Array.findFirstIndex(rows, (row) => row.name === at.name).pipe(
        Option.match({
          onNone: () => cursorAt(rows, at.index),
          onSome: (found) => Cursor.cases.OnOperation.make({ name: at.name, index: found }),
        }),
      ),
  })

export const selectedOperation = (state: OperationsState) => Array.get(rowsOf(state), cursorIndex(state.cursor))

const selectedName = (state: OperationsState) =>
  Cursor.match(state.cursor, {
    AtTop: () => Option.map(selectedOperation(state), (operation) => operation.name),
    OnOperation: (at) => Option.some(at.name),
  })

const keptDetailsScroll = (before: OperationsState, after: OperationsState) =>
  Equal.equals(selectedName(before), selectedName(after)) ? after.detailsScroll : 0

const settled = (before: OperationsState, after: OperationsState): OperationsState => ({
  ...after,
  scrollTop: scrollTopFor(after.scrollTop, {
    selectedIndex: cursorIndex(after.cursor),
    rowCount: rowsOf(after).length,
    viewportRows: visibleRows(after),
  }),
  detailsScroll: keptDetailsScroll(before, after),
})

const followed = (before: OperationsState, after: OperationsState) =>
  settled(before, { ...after, cursor: followCursor(rowsOf(after), after.cursor) })

export const treeChanged: {
  (tree: SpanTree.SpanTree): (state: OperationsState) => OperationsState
  (state: OperationsState, tree: SpanTree.SpanTree): OperationsState
} = Function.dual(2, (state: OperationsState, tree: SpanTree.SpanTree): OperationsState =>
  followed(state, { ...state, tree }),
)

/** `treeChanged` for a hidden pane, whose cursor `shown` puts back on its operation. */
export const treeChangedWhileHidden: {
  (tree: SpanTree.SpanTree): (state: OperationsState) => OperationsState
  (state: OperationsState, tree: SpanTree.SpanTree): OperationsState
} = Function.dual(2, (state: OperationsState, tree: SpanTree.SpanTree): OperationsState => {
  const changed = { ...state, tree }

  return { ...changed, detailsScroll: keptDetailsScroll(state, changed) }
})

export const shown = (state: OperationsState) => followed(state, state)

export const bodyResized: {
  (body: Viewport): (state: OperationsState) => OperationsState
  (state: OperationsState, body: Viewport): OperationsState
} = Function.dual(2, (state: OperationsState, body: Viewport): OperationsState => followed(state, { ...state, body }))

export const cursorMoved: {
  (by: number): (state: OperationsState) => OperationsState
  (state: OperationsState, by: number): OperationsState
} = Function.dual(2, (state: OperationsState, by: number): OperationsState =>
  settled(state, { ...state, cursor: cursorAt(rowsOf(state), cursorIndex(state.cursor) + by) }),
)

export const wentToTop = (state: OperationsState) => settled(state, { ...state, cursor: cursorAtTop })

const sortedBy = (state: OperationsState, sort: OperationsTable.Sort) => followed(state, { ...state, sort })

export const sortedByNext = (state: OperationsState) =>
  sortedBy(state, OperationsTable.nextSort(state.sort, layoutOf(state)))

export const sortReversed = (state: OperationsState) => sortedBy(state, OperationsTable.reversed(state.sort))

export const detailsOf = (state: OperationsState) =>
  Option.match(selectedOperation(state), { onNone: () => noOperationDetails, onSome: operationDetails })

export const detailsScrolled: {
  (by: number): (state: OperationsState) => OperationsState
  (state: OperationsState, by: number): OperationsState
} = Function.dual(2, (state: OperationsState, by: number): OperationsState => ({
  ...state,
  detailsScroll: Details.shownOffset(state.detailsScroll + by, detailsOf(state).full.length, detailsRows(state)),
}))

export const operationsSelected = (state: OperationsState): Option.Option<Selected> =>
  Option.map(selectedOperation(state), (operation) => ({
    copy: Option.some({ name: `the ${operation.name} row`, text: OperationsTable.rowText(operation) }),
    location: Result.fail(`${operation.name} stands for every span of that name, so it has no one source location`),
  }))
