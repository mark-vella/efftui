import * as Option from "effect/Option"

import * as Details from "@efftui/ui/details.ts"
import { split } from "@efftui/ui/layout-budget.ts"
import type { Split } from "@efftui/ui/layout-budget.ts"
import { numberLines } from "@efftui/ui/numbered-lines.ts"
import type { NumberedLine } from "@efftui/ui/numbered-lines.ts"

import * as HeatmapChart from "./HeatmapChart.ts"
import type { Segment } from "./HeatmapChart.ts"
import * as LatencyGrid from "./LatencyGrid.ts"
import * as State from "./state.ts"

export type HeatmapPane = {
  readonly layout: Split
  readonly scope: string
  readonly chart: ReadonlyArray<NumberedLine<ReadonlyArray<Segment>>>
  readonly footer: readonly [] | readonly [string, string]
  readonly details: Details.DetailsView
  readonly detailsTop: number
}

export const heatmapPane = (state: State.HeatmapState): HeatmapPane => {
  const maybeGrid = State.gridOf(state)
  const scope = HeatmapChart.scopeText(State.filterOf(state), maybeGrid)
  const details = State.detailsOf(state)
  const detailsTop = Details.shownOffset(state.detailsScroll, details.full.length, State.detailsRows(state))
  const area = State.chartAreaOf(state.body)
  const layout = split(state.body, "cell")

  return Option.match(maybeGrid, {
    onNone: () => ({ layout, scope, chart: [], footer: [], details, detailsTop }),
    onSome: (latencyGrid) => {
      const cursor = State.cursorCell(latencyGrid, state.cursor)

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
