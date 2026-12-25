import * as Array from "effect/Array"
import * as Function from "effect/Function"

import { CommandMap } from "@efftui/keymap/keybind.ts"
import * as Details from "@efftui/ui/details.ts"
import { plural } from "@efftui/ui/display-text.ts"

import * as HeatmapChart from "./HeatmapChart.ts"
import type { CellSummary, Grid } from "./LatencyGrid.ts"

const listedNames = 8

const nameLines = (summary: CellSummary) => {
  const { names, more } = HeatmapChart.cellNames(summary, listedNames)

  return [
    ...Array.map(names, (nameCount) => Details.fact(nameCount.name, `${nameCount.count}`)),
    ...(more > 0 ? [Details.text(`+${more} more`, "muted")] : []),
  ]
}

const readingLines = (grid: Grid) => [
  Details.text("Columns: end time, newest right"),
  Details.text("Rows: duration, slowest at top"),
  Details.text("░▒▓█ log density; █ = busiest"),
  Details.DetailLine.Hint({
    text: `busiest cell holds ${plural(grid.mostSpans, "span")}`,
    command: CommandMap.heatmap_busiest,
    action: "jumps to it",
  }),
]

const countLine = (summary: CellSummary) =>
  Details.title(`${HeatmapChart.bandRange(summary.band)} · ${plural(summary.count, "span")}`)

const endedLine = (summary: CellSummary) => Details.text(HeatmapChart.relativeEnded(summary), "muted")

export const cellDetails: {
  (summary: CellSummary): (grid: Grid) => Details.DetailsView
  (grid: Grid, summary: CellSummary): Details.DetailsView
} = Function.dual(2, (grid: Grid, summary: CellSummary): Details.DetailsView => ({
  title: "Selected cell",
  full: [
    countLine(summary),
    endedLine(summary),
    ...(summary.count === 0
      ? [Details.blank, Details.text("No spans ended in this cell.", "muted")]
      : Details.group("Span names in this cell", nameLines(summary))),
    ...Details.group("Reading the grid", readingLines(grid)),
  ],
  summary: [
    { line: countLine(summary), rank: 0 },
    { line: endedLine(summary), rank: 1 },
    { line: Details.text(summary.count === 0 ? "no spans" : HeatmapChart.compactNames(summary), "muted"), rank: 2 },
  ],
}))

export const noCellDetails: Details.DetailsView = {
  title: "Selected cell",
  full: [Details.text("No ended spans yet.", "muted")],
  summary: [{ line: Details.text("No ended spans yet.", "muted"), rank: 0 }],
}
