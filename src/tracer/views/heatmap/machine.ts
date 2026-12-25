import * as Equal from "effect/Equal"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import type { EventFromLogic } from "xstate"

import { Viewport } from "@efftui/app/scroll.ts"
import { selectionActions, selectionEvents } from "@efftui/commands/CommandRequests.ts"
import type { Selected } from "@efftui/commands/selection.ts"
import { treeChanges } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import * as Details from "@efftui/ui/details.ts"
import { chartArea, detailsArea, split } from "@efftui/ui/layout-budget.ts"
import { setupEffect } from "@xstate/effect"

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

const HeatmapContext = Schema.Struct({
  tree: SpanTree.SpanTreeSchema,
  filter: LatencyGrid.NameFilter,
  cursor: Cursor,
  body: Viewport,
  detailsScroll: Schema.Int,
})

export type HeatmapContext = typeof HeatmapContext.Type

export const chartAreaOf: (body: Viewport) => Viewport = Function.memoize((body) => chartArea(split(body, "cell")))

const gridFor: (spans: ReadonlyArray<EndedSpan>) => (area: Viewport) => (filter: NameFilter) => Option.Option<Grid> =
  Function.memoize((spans) =>
    Function.memoize((area) =>
      Function.memoize((filter) => LatencyGrid.grid(spans, HeatmapChart.gridSize(area), filter)),
    ),
  )

const spansOf = (context: HeatmapContext) => LatencyGrid.endedSpans(context.tree)

export const filterOf = (context: HeatmapContext) => LatencyGrid.shownFilter(spansOf(context), context.filter)

export const gridOf = (context: HeatmapContext) =>
  gridFor(spansOf(context))(chartAreaOf(context.body))(filterOf(context))

export const cursorCell: {
  (cursor: Cursor): (grid: Grid) => Cell
  (grid: Grid, cursor: Cursor): Cell
} = Function.dual(2, (grid: Grid, cursor: Cursor): Cell =>
  Cursor.match(cursor, {
    OnBusiest: () => grid.busiest,
    OnPoint: (point) => LatencyGrid.cellOfPoint(grid, point),
  }),
)

const moveBy =
  (columns: number, bands: number) =>
  (context: HeatmapContext): { readonly cursor: Cursor } =>
    Option.match(gridOf(context), {
      onNone: () => ({ cursor: context.cursor }),
      onSome: (grid) => {
        const { column, band } = cursorCell(grid, context.cursor)

        return {
          cursor: Cursor.cases.OnPoint.make(
            LatencyGrid.pointOfCell(
              grid,
              LatencyGrid.clampedCell(grid, { column: column + columns, band: band + bands }),
            ),
          ),
        }
      },
    })

const spansAtPoint = (context: HeatmapContext, point: LatencyGrid.Point) =>
  gridOf(context).pipe(
    Option.filter((grid) => LatencyGrid.holdsPoint(grid, point)),
    Option.map((grid) => LatencyGrid.countAt(grid, LatencyGrid.cellOfPoint(grid, point))),
  )

const hasSpans = (count: Option.Option<number>) => Option.exists(count, (spans) => spans > 0)

const cursorAfterNewSpans = (before: HeatmapContext, after: HeatmapContext): Cursor =>
  Cursor.match(before.cursor, {
    OnBusiest: () => before.cursor,
    OnPoint: (point) => {
      const now = spansAtPoint(after, point)
      const emptied = hasSpans(spansAtPoint(before, point)) && !hasSpans(now)

      return Option.isSome(now) && !emptied ? before.cursor : onBusiest
    },
  })

const cursorForFilter = (context: HeatmapContext, filter: NameFilter): Cursor => {
  const withFilter = { ...context, filter }

  return Cursor.match(context.cursor, {
    OnBusiest: () => context.cursor,
    OnPoint: (point) => (hasSpans(spansAtPoint(withFilter, point)) ? context.cursor : onBusiest),
  })
}

const filteredBy = (context: HeatmapContext, filter: NameFilter) => ({
  filter,
  cursor: cursorForFilter(context, filter),
})

const summaryOf = (context: HeatmapContext) =>
  Option.map(gridOf(context), (grid) => LatencyGrid.summary(grid, cursorCell(grid, context.cursor)))

const selectedPopulation = (context: HeatmapContext) =>
  Option.map(summaryOf(context), ({ band, endedBetween }) => ({ band, endedBetween, filter: filterOf(context) }))

const withCell = (context: HeatmapContext, change: Partial<HeatmapContext>) => {
  const next = { ...context, ...change }

  return {
    ...change,
    detailsScroll: Equal.equals(selectedPopulation(context), selectedPopulation(next)) ? next.detailsScroll : 0,
  }
}

export const detailsOf = (context: HeatmapContext) =>
  Option.match(gridOf(context), {
    onNone: () => noCellDetails,
    onSome: (grid) => cellDetails(grid, LatencyGrid.summary(grid, cursorCell(grid, context.cursor))),
  })

export const detailsRows = (context: HeatmapContext) => detailsArea(split(context.body, "cell")).rows

const scrollDetails = (context: HeatmapContext, by: number) =>
  Details.shownOffset(context.detailsScroll + by, detailsOf(context).full.length, detailsRows(context))

export const heatmapSelected = (context: HeatmapContext): Option.Option<Selected> =>
  Option.map(summaryOf(context), (summary) => ({
    copy: Option.some({ name: "the heatmap cell", text: HeatmapChart.copiedText(summary) }),
    location: Result.fail("A heatmap cell stands for every span that ended in it, so it has no one source location"),
  }))

const NoPayload = Schema.Struct({})

export const heatmapMachine = setupEffect({
  schemas: {
    context: HeatmapContext,
    events: {
      "TREE.CHANGED": Schema.Struct({ tree: SpanTree.SpanTreeSchema }),
      "VIEWPORT.RESIZED": Viewport,
      "CURSOR.LEFT": NoPayload,
      "CURSOR.RIGHT": NoPayload,
      "CURSOR.UP": NoPayload,
      "CURSOR.DOWN": NoPayload,
      "CURSOR.BUSIEST": NoPayload,
      "FILTER.NEXT": NoPayload,
      "FILTER.PREVIOUS": NoPayload,
      "DETAILS.SCROLL_DOWN": NoPayload,
      "DETAILS.SCROLL_UP": NoPayload,
      "PANE.SHOWN": NoPayload,
      "PANE.HIDDEN": NoPayload,
      ...selectionEvents,
    },
  },
  actions: selectionActions(heatmapSelected),
  actors: { treeChanges: treeChanges() },
}).createMachine({
  id: "heatmap",
  context: {
    tree: SpanTree.empty,
    filter: LatencyGrid.allNames,
    cursor: onBusiest,
    body: { columns: 0, rows: 0 },
    detailsScroll: 0,
  },
  on: {
    "VIEWPORT.RESIZED": ({ context, event }) => ({ context: withCell(context, { body: event }) }),
    "CURSOR.LEFT": ({ context }) => ({ context: withCell(context, moveBy(-1, 0)(context)) }),
    "CURSOR.RIGHT": ({ context }) => ({ context: withCell(context, moveBy(1, 0)(context)) }),
    "CURSOR.UP": ({ context }) => ({ context: withCell(context, moveBy(0, 1)(context)) }),
    "CURSOR.DOWN": ({ context }) => ({ context: withCell(context, moveBy(0, -1)(context)) }),
    "CURSOR.BUSIEST": ({ context }) => ({ context: withCell(context, { cursor: onBusiest }) }),
    "FILTER.NEXT": ({ context }) => ({
      context: withCell(context, filteredBy(context, LatencyGrid.nextFilter(spansOf(context), filterOf(context)))),
    }),
    "FILTER.PREVIOUS": ({ context }) => ({
      context: withCell(context, filteredBy(context, LatencyGrid.previousFilter(spansOf(context), filterOf(context)))),
    }),
    "DETAILS.SCROLL_DOWN": ({ context }) => ({ context: { detailsScroll: scrollDetails(context, 1) } }),
    "DETAILS.SCROLL_UP": ({ context }) => ({ context: { detailsScroll: scrollDetails(context, -1) } }),
    "VALUE.COPY": (args, enq) => enq(args.actions.requestCopy, args),
    "LOCATION.REVEAL": (args, enq) => enq(args.actions.requestReveal, args),
  },
  initial: "hidden",
  states: {
    hidden: {
      on: {
        "PANE.SHOWN": { target: "shown" },
      },
    },
    shown: {
      invoke: { src: "treeChanges" },
      on: {
        "TREE.CHANGED": ({ context, event }) => ({
          context: withCell(context, {
            tree: event.tree,
            cursor: cursorAfterNewSpans(context, { ...context, tree: event.tree }),
          }),
        }),
        "PANE.HIDDEN": { target: "hidden" },
      },
    },
  },
})

export type HeatmapEvent = EventFromLogic<typeof heatmapMachine>
