import * as Equal from "effect/Equal"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { Viewport } from "@efftui/app/scroll.ts"
import type { Selected } from "@efftui/commands/selection.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import * as Details from "@efftui/ui/details.ts"
import * as LayoutBudget from "@efftui/ui/layout-budget.ts"

import * as HeatmapChart from "./HeatmapChart.ts"
import * as LatencyGrid from "./LatencyGrid.ts"
import { cellDetails, noCellDetails } from "./details.ts"

type Cursor = typeof Cursor.Type

const Cursor = Schema.TaggedUnion({
  OnBusiest: {},
  OnPoint: { end: Schema.BigInt, bucket: Schema.Int },
})

const onBusiest = Cursor.cases.OnBusiest.make({})

export type HeatmapState = typeof HeatmapState.Type

export const HeatmapState = Schema.Struct({
  tree: SpanTree.SpanTreeSchema,
  filter: LatencyGrid.NameFilter,
  cursor: Cursor,
  body: Viewport,
  detailsScroll: Schema.Int,
})

export const initialState: HeatmapState = {
  tree: SpanTree.empty,
  filter: LatencyGrid.allNames,
  cursor: onBusiest,
  body: { columns: 0, rows: 0 },
  detailsScroll: 0,
}

export const chartAreaOf: (body: Viewport) => Viewport = Function.memoize(
  Function.flow(LayoutBudget.split("cell"), LayoutBudget.chartArea),
)

const gridFor: (
  spans: ReadonlyArray<LatencyGrid.EndedSpan>,
) => (area: Viewport) => (filter: LatencyGrid.NameFilter) => Option.Option<LatencyGrid.Grid> = Function.memoize(
  (spans) =>
    Function.memoize((area) =>
      Function.memoize((filter) => LatencyGrid.grid(spans, HeatmapChart.gridSize(area), filter)),
    ),
)

const spansOf = (state: HeatmapState) => LatencyGrid.endedSpans(state.tree)

export const filterOf = (state: HeatmapState) => LatencyGrid.shownFilter(spansOf(state), state.filter)

export const gridOf = (state: HeatmapState) => {
  const gridOfSpans = gridFor(spansOf(state))
  const gridInArea = gridOfSpans(chartAreaOf(state.body))

  return gridInArea(filterOf(state))
}

export const cursorCell: {
  (cursor: Cursor): (grid: LatencyGrid.Grid) => LatencyGrid.Cell
  (grid: LatencyGrid.Grid, cursor: Cursor): LatencyGrid.Cell
} = Function.dual(2, (grid: LatencyGrid.Grid, cursor: Cursor): LatencyGrid.Cell =>
  Cursor.match(cursor, {
    OnBusiest: () => grid.busiest,
    OnPoint: (point) => LatencyGrid.cellOfPoint(grid, point),
  }),
)

const spansAtPoint = (state: HeatmapState, point: LatencyGrid.Point) =>
  gridOf(state).pipe(
    Option.filter((grid) => LatencyGrid.holdsPoint(grid, point)),
    Option.map((grid) => LatencyGrid.countAt(grid, LatencyGrid.cellOfPoint(grid, point))),
  )

const hasSpans = (maybeCount: Option.Option<number>) => Option.exists(maybeCount, (count) => count > 0)

const cursorAfterNewSpans = (before: HeatmapState, after: HeatmapState): Cursor =>
  Cursor.match(before.cursor, {
    OnBusiest: () => before.cursor,
    OnPoint: (point) => {
      const maybeCount = spansAtPoint(after, point)
      const emptied = hasSpans(spansAtPoint(before, point)) && !hasSpans(maybeCount)

      return Option.isSome(maybeCount) && !emptied ? before.cursor : onBusiest
    },
  })

const cursorForFilter = (state: HeatmapState, filter: LatencyGrid.NameFilter): Cursor => {
  const withFilter = { ...state, filter }

  return Cursor.match(state.cursor, {
    OnBusiest: () => state.cursor,
    OnPoint: (point) => (hasSpans(spansAtPoint(withFilter, point)) ? state.cursor : onBusiest),
  })
}

const summaryOf = (state: HeatmapState) =>
  gridOf(state).pipe(Option.map((grid) => LatencyGrid.summary(grid, cursorCell(grid, state.cursor))))

const selectedPopulation = (state: HeatmapState) =>
  Option.map(summaryOf(state), (summary) => ({
    band: summary.band,
    endedBetween: summary.endedBetween,
    filter: filterOf(state),
  }))

/** `after`, with its details back at the top when its cell counts other spans than the one in `before`. */
const withDetailsFor = (before: HeatmapState, after: HeatmapState): HeatmapState => ({
  ...after,
  detailsScroll: Equal.equals(selectedPopulation(before), selectedPopulation(after)) ? after.detailsScroll : 0,
})

export const treeChanged: {
  (tree: SpanTree.SpanTree): (state: HeatmapState) => HeatmapState
  (state: HeatmapState, tree: SpanTree.SpanTree): HeatmapState
} = Function.dual(2, (state: HeatmapState, tree: SpanTree.SpanTree): HeatmapState => {
  const changed = { ...state, tree }

  return withDetailsFor(state, { ...changed, cursor: cursorAfterNewSpans(state, changed) })
})

export const bodyResized: {
  (body: Viewport): (state: HeatmapState) => HeatmapState
  (state: HeatmapState, body: Viewport): HeatmapState
} = Function.dual(2, (state: HeatmapState, body: Viewport): HeatmapState => withDetailsFor(state, { ...state, body }))

/** How far the cursor moves: positive columns are later, positive bands slower. */
type CellStep = { readonly columns: number; readonly bands: number }

/** Moves the cursor, which stops at the edge of the grid. */
export const cursorMoved: {
  (by: CellStep): (state: HeatmapState) => HeatmapState
  (state: HeatmapState, by: CellStep): HeatmapState
} = Function.dual(2, (state: HeatmapState, by: CellStep): HeatmapState =>
  Option.match(gridOf(state), {
    onNone: () => state,
    onSome: (grid) => {
      const { column, band } = cursorCell(grid, state.cursor)
      const cell = LatencyGrid.clampedCell(grid, { column: column + by.columns, band: band + by.bands })

      return withDetailsFor(state, {
        ...state,
        cursor: Cursor.cases.OnPoint.make(LatencyGrid.pointOfCell(grid, cell)),
      })
    },
  }),
)

export const wentToBusiest = (state: HeatmapState): HeatmapState =>
  withDetailsFor(state, { ...state, cursor: onBusiest })

const filteredBy = (state: HeatmapState, filter: LatencyGrid.NameFilter): HeatmapState =>
  withDetailsFor(state, { ...state, filter, cursor: cursorForFilter(state, filter) })

export const filteredByNext = (state: HeatmapState) =>
  filteredBy(state, LatencyGrid.nextFilter(spansOf(state), filterOf(state)))

export const filteredByPrevious = (state: HeatmapState) =>
  filteredBy(state, LatencyGrid.previousFilter(spansOf(state), filterOf(state)))

export const detailsOf = (state: HeatmapState) =>
  Option.match(gridOf(state), {
    onNone: () => noCellDetails,
    onSome: (grid) => cellDetails(grid, LatencyGrid.summary(grid, cursorCell(grid, state.cursor))),
  })

export const detailsRows = (state: HeatmapState) =>
  Function.pipe(state.body, LayoutBudget.split("cell"), LayoutBudget.detailsArea).rows

export const detailsScrolled: {
  (by: number): (state: HeatmapState) => HeatmapState
  (state: HeatmapState, by: number): HeatmapState
} = Function.dual(2, (state: HeatmapState, by: number): HeatmapState => ({
  ...state,
  detailsScroll: Details.shownOffset(state.detailsScroll + by, detailsOf(state).full.length, detailsRows(state)),
}))

export const heatmapSelected = (state: HeatmapState): Option.Option<Selected> =>
  Option.map(summaryOf(state), (summary) => ({
    copy: Option.some({ name: "the heatmap cell", text: HeatmapChart.copiedText(summary) }),
    location: Result.fail("A heatmap cell stands for every span that ended in it, so it has no one source location"),
  }))
