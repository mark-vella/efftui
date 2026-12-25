import * as Option from "effect/Option"

import * as Details from "@efftui/ui/details.ts"
import { split } from "@efftui/ui/layout-budget.ts"
import type { Split } from "@efftui/ui/layout-budget.ts"
import { numberLines } from "@efftui/ui/numbered-lines.ts"
import type { NumberedLine } from "@efftui/ui/numbered-lines.ts"

import * as HeatmapChart from "./HeatmapChart.ts"
import type { Segment } from "./HeatmapChart.ts"
import * as LatencyGrid from "./LatencyGrid.ts"
import * as Machine from "./machine.ts"

export type HeatmapPane = {
  readonly layout: Split
  readonly scope: string
  readonly chart: ReadonlyArray<NumberedLine<ReadonlyArray<Segment>>>
  readonly footer: readonly [] | readonly [string, string]
  readonly details: Details.DetailsView
  readonly detailsTop: number
}

export const heatmapPane = (context: Machine.HeatmapContext): HeatmapPane => {
  const maybeGrid = Machine.gridOf(context)
  const scope = HeatmapChart.scopeText(Machine.filterOf(context), maybeGrid)
  const details = Machine.detailsOf(context)
  const detailsTop = Details.shownOffset(context.detailsScroll, details.full.length, Machine.detailsRows(context))
  const area = Machine.chartAreaOf(context.body)
  const layout = split(context.body, "cell")

  return Option.match(maybeGrid, {
    onNone: () => ({ layout, scope, chart: [], footer: [], details, detailsTop }),
    onSome: (latencyGrid) => {
      const cursor = Machine.cursorCell(latencyGrid, context.cursor)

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
