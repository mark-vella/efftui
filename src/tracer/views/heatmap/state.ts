import * as Equal from "effect/Equal"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { Viewport } from "@efftui/app/scroll.ts"
import type { Selected } from "@efftui/commands/selection.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import * as Details from "@efftui/ui/details.ts"
import { chartArea, detailsArea, split } from "@efftui/ui/layout-budget.ts"

import * as HeatmapChart from "./HeatmapChart.ts"
import * as LatencyGrid from "./LatencyGrid.ts"
import type { Cell, EndedSpan, Grid, NameFilter } from "./LatencyGrid.ts"
import { cellDetails, noCellDetails } from "./details.ts"

const Cursor = Schema.TaggedUnion({
  OnBusiest: {},
  OnPoint: { end: Schema.BigInt, bucket: Schema.Int },
})

type Cursor = typeof Cursor.Type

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

export const chartAreaOf: (body: Viewport) => Viewport = Function.memoize((body) => chartArea(split(body, "cell")))

const gridFor: (spans: ReadonlyArray<EndedSpan>) => (area: Viewport) => (filter: NameFilter) => Option.Option<Grid> =
  Function.memoize((spans) =>
    Function.memoize((area) =>
      Function.memoize((filter) => LatencyGrid.grid(spans, HeatmapChart.gridSize(area), filter)),
    ),
  )

const spansOf = (state: HeatmapState) => LatencyGrid.endedSpans(state.tree)

export const filterOf = (state: HeatmapState) => LatencyGrid.shownFilter(spansOf(state), state.filter)

export const gridOf = (state: HeatmapState) => gridFor(spansOf(state))(chartAreaOf(state.body))(filterOf(state))

export const cursorCell: {
  (cursor: Cursor): (grid: Grid) => Cell
  (grid: Grid, cursor: Cursor): Cell
} = Function.dual(2, (grid: Grid, cursor: Cursor): Cell =>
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

const hasSpans = (count: Option.Option<number>) => Option.exists(count, (spans) => spans > 0)

const cursorAfterNewSpans = (before: HeatmapState, after: HeatmapState): Cursor =>
  Cursor.match(before.cursor, {
    OnBusiest: () => before.cursor,
    OnPoint: (point) => {
      const now = spansAtPoint(after, point)
      const emptied = hasSpans(spansAtPoint(before, point)) && !hasSpans(now)

      return Option.isSome(now) && !emptied ? before.cursor : onBusiest
    },
  })

const cursorForFilter = (state: HeatmapState, filter: NameFilter): Cursor => {
  const withFilter = { ...state, filter }

  return Cursor.match(state.cursor, {
    OnBusiest: () => state.cursor,
    OnPoint: (point) => (hasSpans(spansAtPoint(withFilter, point)) ? state.cursor : onBusiest),
  })
}

const summaryOf = (state: HeatmapState) =>
  Option.map(gridOf(state), (grid) => LatencyGrid.summary(grid, cursorCell(grid, state.cursor)))

const selectedPopulation = (state: HeatmapState) =>
  Option.map(summaryOf(state), ({ band, endedBetween }) => ({ band, endedBetween, filter: filterOf(state) }))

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

/** Moves the cursor by cells, later and slower for positive numbers, and stops at the edge of the grid. */
export const cursorMoved: {
  (by: { readonly columns: number; readonly bands: number }): (state: HeatmapState) => HeatmapState
  (state: HeatmapState, by: { readonly columns: number; readonly bands: number }): HeatmapState
} = Function.dual(
  2,
  (state: HeatmapState, by: { readonly columns: number; readonly bands: number }): HeatmapState =>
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

const filteredBy = (state: HeatmapState, filter: NameFilter): HeatmapState =>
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

export const detailsRows = (state: HeatmapState) => detailsArea(split(state.body, "cell")).rows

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
