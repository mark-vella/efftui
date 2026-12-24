import * as Option from "effect/Option"

import * as Details from "@efftui/ui/details.ts"
import { split } from "@efftui/ui/layout-budget.ts"
import type { Split } from "@efftui/ui/layout-budget.ts"
import { numberLines } from "@efftui/ui/numbered-lines.ts"
import type { NumberedLine } from "@efftui/ui/numbered-lines.ts"

import * as HeatmapChart from "./HeatmapChart.ts"
import type { Segment } from "./HeatmapChart.ts"
import * as LatencyGrid from "./LatencyGrid.ts"
import { chartAreaOf, cursorCell, detailsOf, detailsRows, filterOf, gridOf } from "./machine.ts"
import type { HeatmapContext } from "./machine.ts"

export type HeatmapPane = {
  readonly layout: Split
  readonly scope: string
  readonly chart: ReadonlyArray<NumberedLine<ReadonlyArray<Segment>>>
  readonly footer: readonly [] | readonly [string, string]
  readonly details: Details.DetailsView
  readonly detailsTop: number
}

export const heatmapPane = (context: HeatmapContext): HeatmapPane => {
  const grid = gridOf(context)
  const scope = HeatmapChart.scopeText(filterOf(context), grid)
  const details = detailsOf(context)
  const detailsTop = Details.shownOffset(context.detailsScroll, details.full.length, detailsRows(context))
  const area = chartAreaOf(context.body)
  const layout = split(context.body, "cell")

  return Option.match(grid, {
    onNone: () => ({ layout, scope, chart: [], footer: [], details, detailsTop }),
    onSome: (latencyGrid) => {
      const cursor = cursorCell(latencyGrid, context.cursor)

      return {
        layout,
        scope,
        chart: numberLines(HeatmapChart.chartRows(latencyGrid, cursor, HeatmapChart.gridSize(area).rows)),
        footer: HeatmapChart.footerLines(LatencyGrid.summary(latencyGrid, cursor), area.columns),
        details,
        detailsTop,
      }
    },
  })
}
