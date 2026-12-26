import * as Array from "effect/Array"
import * as Equal from "effect/Equal"
import * as Function from "effect/Function"
import * as HashSet from "effect/HashSet"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { scrollTopFor, Viewport } from "@efftui/app/scroll.ts"
import type { Selected } from "@efftui/commands/selection.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { noSpanDetails, spanDetails } from "@efftui/tracer/details.ts"
import * as Details from "@efftui/ui/details.ts"
import * as LayoutBudget from "@efftui/ui/layout-budget.ts"

type Cursor = typeof Cursor.Type

const Cursor = Schema.TaggedUnion({
  FollowingNewest: {},
  OnSpan: { spanId: Schema.String, index: Schema.Int },
})

export type TracerState = typeof TracerState.Type

export const TracerState = Schema.Struct({
  tree: SpanTree.SpanTreeSchema,
  expanded: Schema.HashSet(Schema.String),
  cursor: Cursor,
  scrollTop: Schema.Int,
  body: Viewport,
  now: Schema.BigInt,
  details: Details.LineCursor,
})

const followingNewest = Cursor.cases.FollowingNewest.make({})

export const initialState: TracerState = {
  tree: SpanTree.empty,
  expanded: HashSet.empty(),
  cursor: followingNewest,
  scrollTop: 0,
  body: { columns: 0, rows: 0 },
  now: 0n,
  details: Details.cursorAtTop,
}

const onSpan = (spanId: string, index: number) => Cursor.cases.OnSpan.make({ spanId, index })

export const cursorIndex = Cursor.match({ FollowingNewest: () => 0, OnSpan: (at) => at.index })

type Rows = ReadonlyArray<SpanTree.VisibleSpan>

const visibleRowsIn = Function.memoize((tree: SpanTree.SpanTree) =>
  Function.memoize((expanded: HashSet.HashSet<string>): Rows => SpanTree.visibleRows(tree, expanded)),
)

/** Every row, on screen or not. The same tree and expanded spans return the same array. */
export const rowsOf = (state: TracerState) => Function.pipe(state.expanded, visibleRowsIn(state.tree))

export const layoutOf = (state: TracerState) => LayoutBudget.split(state.body, "row")

export const visibleRows = Function.flow(layoutOf, LayoutBudget.tableRows)

const selectedRow = (state: TracerState) => Array.get(rowsOf(state), cursorIndex(state.cursor))

export const selectedSpanId = Function.flow(
  selectedRow,
  Option.map((row) => row.node.spanId),
)

const cursorAt = (rows: Rows, index: number): Cursor => {
  const clamped = Number.clamp(index, { minimum: 0, maximum: Number.max(rows.length - 1, 0) })

  return Option.match(Array.get(rows, clamped), {
    onNone: () => followingNewest,
    onSome: (row) => onSpan(row.node.spanId, clamped),
  })
}

const followCursor = (rows: Rows, cursor: Cursor): Cursor =>
  Cursor.match(cursor, {
    FollowingNewest: () => followingNewest,
    OnSpan: (at) =>
      Array.findFirstIndex(rows, (row) => row.node.spanId === at.spanId).pipe(
        Option.match({
          onNone: () => cursorAt(rows, at.index),
          onSome: (found) => onSpan(at.spanId, found),
        }),
      ),
  })

const settled = (before: TracerState, after: TracerState): TracerState => {
  const rows = rowsOf(after)
  const sameSpan = Equal.equals(selectedSpanId(before), selectedSpanId(after))

  return {
    ...after,
    scrollTop: scrollTopFor(after.scrollTop, {
      selectedIndex: cursorIndex(after.cursor),
      rowCount: rows.length,
      viewportRows: visibleRows(after),
    }),
    details: sameSpan ? after.details : Details.cursorAtTop,
  }
}

export const treeChanged: {
  (tree: SpanTree.SpanTree, now: bigint): (state: TracerState) => TracerState
  (state: TracerState, tree: SpanTree.SpanTree, now: bigint): TracerState
} = Function.dual(3, (state: TracerState, tree: SpanTree.SpanTree, now: bigint): TracerState => {
  const changed = { ...state, tree, now }

  return settled(state, { ...changed, cursor: followCursor(rowsOf(changed), state.cursor) })
})

export const bodyResized: {
  (body: Viewport): (state: TracerState) => TracerState
  (state: TracerState, body: Viewport): TracerState
} = Function.dual(2, (state: TracerState, body: Viewport): TracerState => settled(state, { ...state, body }))

const isOpen = (row: SpanTree.VisibleSpan) => row.hasChildren && row.isExpanded

const isExpandedRow = (rows: Rows, index: number) => Option.exists(Array.get(rows, index), isOpen)

const followingAtTop = (rows: Rows, from: Cursor, to: Cursor) =>
  cursorIndex(to) === 0 && (cursorIndex(from) === 0 || !isExpandedRow(rows, 0)) ? followingNewest : to

export const cursorMoved: {
  (by: number): (state: TracerState) => TracerState
  (state: TracerState, by: number): TracerState
} = Function.dual(2, (state: TracerState, by: number): TracerState => {
  const rows = rowsOf(state)
  const cursor = followingAtTop(rows, state.cursor, cursorAt(rows, cursorIndex(state.cursor) + by))

  return settled(state, { ...state, cursor })
})

export const wentToNewest = (state: TracerState) => settled(state, { ...state, cursor: followingNewest })

/** The cursor stays on `row`, also when it was only there because it followed the newest span. */
const withExpanded = (state: TracerState, row: SpanTree.VisibleSpan, expanded: HashSet.HashSet<string>) => {
  const changed = { ...state, expanded }
  const cursor = followCursor(rowsOf(changed), onSpan(row.node.spanId, cursorIndex(state.cursor)))

  return settled(state, { ...changed, cursor })
}

const expand = (state: TracerState, row: SpanTree.VisibleSpan) =>
  withExpanded(state, row, HashSet.add(state.expanded, row.node.spanId))

const collapse = (state: TracerState, row: SpanTree.VisibleSpan) =>
  withExpanded(state, row, HashSet.remove(state.expanded, row.node.spanId))

const toParent = (state: TracerState, row: SpanTree.VisibleSpan) => {
  const rows = rowsOf(state)
  const above = Array.take(rows, cursorIndex(state.cursor))

  return Array.findLastIndex(above, (candidate) => candidate.depth < row.depth).pipe(
    Option.match({
      onNone: () => state,
      onSome: (index) => settled(state, { ...state, cursor: cursorAt(rows, index) }),
    }),
  )
}

export const rowExpanded = (state: TracerState) =>
  selectedRow(state).pipe(
    Option.filter((row) => row.hasChildren && !row.isExpanded),
    Option.match({ onNone: () => state, onSome: (row) => expand(state, row) }),
  )

export const rowCollapsed = (state: TracerState) =>
  Option.match(selectedRow(state), {
    onNone: () => state,
    onSome: (row) => (isOpen(row) ? collapse(state, row) : toParent(state, row)),
  })

export const rowToggled = (state: TracerState) =>
  selectedRow(state).pipe(
    Option.filter((row) => row.hasChildren),
    Option.match({
      onNone: () => state,
      onSome: (row) => (isOpen(row) ? collapse(state, row) : expand(state, row)),
    }),
  )

export const detailsOf = (state: TracerState) =>
  selectedSpanId(state).pipe(
    Option.flatMap((spanId) => spanDetails(state.tree, spanId, state.now)),
    Option.getOrElse(() => noSpanDetails),
  )

export const detailsRows = (state: TracerState) => LayoutBudget.detailsArea(layoutOf(state)).rows

export const detailsMoved: {
  (by: number): (state: TracerState) => TracerState
  (state: TracerState, by: number): TracerState
} = Function.dual(2, (state: TracerState, by: number): TracerState => ({
  ...state,
  details: Details.movedCursor(state.details, { lines: detailsOf(state).full, rows: detailsRows(state), offset: by }),
}))

/** The state a reset starts from: the tree empties once the store says so. */
export const startedAfresh = (state: TracerState): TracerState => ({
  ...initialState,
  tree: state.tree,
  body: state.body,
  now: state.now,
})

export const tracerSelected = (state: TracerState): Option.Option<Selected> =>
  Option.map(selectedRow(state), (row) => ({
    copy: Option.some({ name: `the span ID of ${SpanTree.label(row.node)}`, text: row.node.spanId }),
    location: SpanTree.revealedLocation(row.node),
  }))

export const tracerDetailsSelected = (state: TracerState): Option.Option<Selected> =>
  Option.map(tracerSelected(state), (selected) => ({
    ...selected,
    copy: Details.copyAtCursor(state.details, detailsOf(state).full),
  }))

const isRunning = SpanTree.SpanStatus.$is("Running")

/** Whether a row on screen shows a running span, whose time grows with the clock. */
export const isTicking = (state: TracerState) =>
  Function.pipe(
    rowsOf(state),
    Array.drop(state.scrollTop),
    Array.take(visibleRows(state)),
    Array.some((row) => isRunning(SpanTree.status(row.node))),
  )
