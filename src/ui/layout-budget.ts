import * as Data from "effect/Data"
import * as Function from "effect/Function"
import * as Number from "effect/Number"

import type { Viewport } from "@efftui/app/scroll.ts"

export type DetailsKind = "row" | "cell" | "debug" | "clients" | "flame"

export type Split = {
  readonly beside: boolean
  readonly roomy: boolean
  readonly main: Viewport
  readonly details: Viewport
}

export const headerRows = 4

const statusRows = 1

/** The room a view gets in a terminal of this size, for a view that has not measured itself yet. */
export const terminalBody = (terminal: Viewport): Viewport => ({
  columns: terminal.columns,
  rows: Number.max(terminal.rows - headerRows - statusRows, 0),
})

export const isMeasured = (size: Viewport) => size.columns > 0

const besideFrom = 100

const detailsShare = 0.36

const fewestDetailsColumns = 34

const mostDetailsColumns = 60

const roomyFromRows = 16

const frameCells = 2

const paddingCells = 2

type StackedKind = Exclude<DetailsKind, "flame">

const preferredDetailsRows: Record<StackedKind, number> = { row: 8, cell: 5, debug: 5, clients: 5 }

const fewestDetailsRows = 3

const fewestMainRows: Record<StackedKind, number> = {
  row: frameCells + 6,
  cell: frameCells + 6,
  debug: frameCells + 6,
  clients: frameCells + 2,
}

const tooShortToStack = (body: Viewport, kind: StackedKind) =>
  kind === "clients" && body.rows < preferredDetailsRows.clients + fewestMainRows.clients

const graphShare = 0.64

const fewestGraphRows = 4

const fewestFlameDetailsRows = 3

const flameSplit = (body: Viewport): Split => {
  const roomy = body.columns >= besideFrom

  const graphRows = Number.min(
    Number.clamp(Math.round(body.rows * graphShare), {
      minimum: fewestGraphRows,
      maximum: Number.max(body.rows - fewestFlameDetailsRows, fewestGraphRows),
    }),
    body.rows,
  )

  return {
    beside: false,
    roomy,
    main: { columns: body.columns, rows: graphRows },
    details: { columns: body.columns, rows: body.rows - graphRows },
  }
}

export const split: {
  (kind: DetailsKind): (body: Viewport) => Split
  (body: Viewport, kind: DetailsKind): Split
} = Function.dual(2, (body: Viewport, kind: DetailsKind): Split => {
  if (kind === "flame") {
    return flameSplit(body)
  }

  if (body.columns >= besideFrom || tooShortToStack(body, kind)) {
    const detailsColumns = Number.clamp(Math.floor(body.columns * detailsShare), {
      minimum: fewestDetailsColumns,
      maximum: mostDetailsColumns,
    })

    return {
      beside: true,
      roomy: body.rows >= roomyFromRows,
      main: { columns: Number.max(body.columns - detailsColumns, 0), rows: body.rows },
      details: { columns: detailsColumns, rows: body.rows },
    }
  }

  const detailsRows = Number.max(
    Number.min(preferredDetailsRows[kind], body.rows - fewestMainRows[kind]),
    Number.min(fewestDetailsRows, body.rows),
  )

  return {
    beside: false,
    roomy: false,
    main: { columns: body.columns, rows: Number.max(body.rows - detailsRows, 0) },
    details: { columns: body.columns, rows: detailsRows },
  }
})

export const inside: {
  (roomy: boolean): (outer: Viewport) => Viewport
  (outer: Viewport, roomy: boolean): Viewport
} = Function.dual(2, (outer: Viewport, roomy: boolean): Viewport => ({
  columns: Number.max(outer.columns - frameCells - (roomy ? paddingCells : 0), 0),
  rows: Number.max(outer.rows - frameCells, 0),
}))

export const tableRows = (layout: Split) =>
  Number.max(inside(layout.main, layout.roomy).rows - (layout.roomy ? 4 : 3), 0)

export const chartArea = (layout: Split): Viewport => {
  const area = inside(layout.main, layout.roomy)

  return { columns: area.columns, rows: Number.max(area.rows - (layout.roomy ? 5 : 1), 0) }
}

export const detailsArea = (layout: Split): Viewport => inside(layout.details, layout.roomy)

export type FlameRows = {
  readonly blockRows: 1 | 2
  readonly depths: number
  readonly summary: boolean
  readonly blanks: boolean
}

const roomyGraphChrome = 4

const tallBlocksFromDepths = 6

export const flameRows: {
  (totalDepth: number): (layout: Split) => FlameRows
  (layout: Split, totalDepth: number): FlameRows
} = Function.dual(2, (layout: Split, totalDepth: number): FlameRows => {
  const rows = inside(layout.main, layout.roomy).rows
  const tall = layout.roomy && Math.floor((layout.main.rows - 6) / 2) >= Number.min(totalDepth, tallBlocksFromDepths)

  if (tall) {
    return { blockRows: 2, depths: Math.floor((rows - roomyGraphChrome) / 2), summary: true, blanks: true }
  }

  const chrome = Number.min(2, Number.max(rows - 1, 0))

  return { blockRows: 1, depths: Number.max(rows - chrome, 0), summary: chrome === 2, blanks: false }
})

export type ChartsSplit = Data.TaggedEnum<{
  Beside: { readonly roomy: boolean; readonly list: Viewport; readonly details: Viewport }
  Stacked: { readonly list: Viewport; readonly distribution: Viewport; readonly history: Viewport }
}>

export const ChartsSplit = Data.taggedEnum<ChartsSplit>()

const listShare = 0.44

const fewestListColumns = 48

const mostListColumns = 70

const stackedListShare = 0.28

const fewestStackedListRows = 3

const mostStackedListRows = 7

export const chartsSplit = (body: Viewport): ChartsSplit => {
  if (body.columns >= besideFrom) {
    const listColumns = Number.clamp(Math.floor(body.columns * listShare), {
      minimum: fewestListColumns,
      maximum: mostListColumns,
    })

    return ChartsSplit.Beside({
      roomy: body.rows >= roomyFromRows,
      list: { columns: listColumns, rows: body.rows },
      details: { columns: body.columns - listColumns, rows: body.rows },
    })
  }

  const listRows = Number.min(
    Number.clamp(Math.floor(body.rows * stackedListShare), {
      minimum: fewestStackedListRows,
      maximum: mostStackedListRows,
    }),
    body.rows,
  )

  const lower = { columns: body.columns, rows: body.rows - listRows }
  const left = Math.floor(lower.columns / 2)

  return ChartsSplit.Stacked({
    list: { columns: body.columns, rows: listRows },
    distribution: { columns: left, rows: lower.rows },
    history: { columns: lower.columns - left, rows: lower.rows },
  })
}

const summaryRows = 1

const positionRows = 1

const legendRows = 1

const roomyBlankRows = 1

const listChromeRows = (roomy: boolean) => summaryRows + (roomy ? roomyBlankRows : 0) + positionRows

export const metricRows = (layout: Split) =>
  Number.max(inside(layout.main, layout.roomy).rows - listChromeRows(layout.roomy), 0)

export const chartListRows = ChartsSplit.$match({
  Beside: (charts) => Number.max(inside(charts.list, charts.roomy).rows - listChromeRows(charts.roomy) - legendRows, 0),
  Stacked: (charts) => inside(charts.list, false).rows,
})
