import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Record from "effect/Record"

import type { ClientInfo } from "@efftui/devtools/domain.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import { run } from "@efftui/metrics/Run.ts"
import type { Row } from "@efftui/metrics/Run.ts"
import { polledClient, pollingSummary, rowsOf, selectedView, treeSplit } from "@efftui/metrics/facts.ts"
import type { MetricsFacts, PollingSummary } from "@efftui/metrics/facts.ts"
import { SeriesHistory } from "@efftui/metrics/history.ts"
import {
  bucketLabelIn,
  formatCompactNumber,
  formatNumber,
  LabelForm,
  quantileLabel,
  RankBucket,
  rankBucket,
  RankQuantiles,
  roundedBoundsNote,
  typeGlyphs,
} from "@efftui/metrics/metric-view.ts"
import type { DetailRow, Format, MetricView, Notation } from "@efftui/metrics/metric-view.ts"
import { intervalText, lastPollText } from "@efftui/metrics/provenance.ts"
import { plainName, sharedIdNames } from "@efftui/metrics/series-names.ts"
import type { SharedIdNames } from "@efftui/metrics/series-names.ts"
import {
  inBothForms,
  lineWholeOr,
  wordsWithin,
  wrappedInForms,
  wrappedWholeOr,
  wrapSegments,
} from "@efftui/metrics/text.ts"
import { cursorIndex, TreeRow } from "@efftui/metrics/tree.ts"
import * as Details from "@efftui/ui/details.ts"
import { cellWidth, displayText, endEllipsis, padEndToCells } from "@efftui/ui/display-text.ts"
import { detailsArea, inside, metricRows } from "@efftui/ui/layout-budget.ts"
import type { Split } from "@efftui/ui/layout-budget.ts"
import type { RowWindow } from "@efftui/ui/overflow.ts"

const markerOf = (expandable: boolean, expanded: boolean) => {
  if (!expandable) {
    return "·"
  }

  return expanded ? "▾" : "▸"
}

const gap = "  "

const widthOf = (row: Row) => Array.reduce(row, 0, (cells, part) => cells + cellWidth(part.text))

const padded = (row: Row, columns: number): Row => {
  const used = widthOf(row)

  return used >= columns ? row : [...row, run(" ".repeat(columns - used), "muted")]
}

const fewestNameCells = 6

const leadOf = (view: MetricView, marker: string): Row => [
  run(`${marker} `, "muted"),
  run(`${typeGlyphs[view.type]} `, "kind"),
]

const headlineIn = (view: MetricView, columns: number) => {
  const leadCells = widthOf(leadOf(view, "·"))
  const fits = (headline: string) => columns - leadCells - cellWidth(gap) - cellWidth(headline) >= fewestNameCells

  return fits(view.headline) ? view.headline : view.compactHeadline
}

const nameRoom = (view: MetricView, columns: number) =>
  Number.max(columns - widthOf(leadOf(view, "·")) - cellWidth(gap) - cellWidth(headlineIn(view, columns)), 1)

export const treeNames: {
  (shown: ReadonlyArray<MetricView>, columns: number): (views: ReadonlyArray<MetricView>) => SharedIdNames
  (views: ReadonlyArray<MetricView>, shown: ReadonlyArray<MetricView>, columns: number): SharedIdNames
} = Function.dual(
  3,
  (views: ReadonlyArray<MetricView>, shown: ReadonlyArray<MetricView>, columns: number): SharedIdNames =>
    sharedIdNames(views, shown, (view) => nameRoom(view, columns)),
)

const metricLine = (view: MetricView, marker: string, columns: number, names: SharedIdNames): Row => {
  const room = nameRoom(view, columns)
  const name = Option.getOrElse(Record.get(names, view.key), () => plainName(view, room))

  return [...leadOf(view, marker), ...padded(name, room), run(gap, "muted"), run(headlineIn(view, columns), "text")]
}

const detailIndent = "      "

const detailLine = ({ label, labelForm, value, compactValue }: DetailRow, columns: number): Row => {
  const valueColumns = (labelText: string) =>
    columns - cellWidth(detailIndent) - cellWidth(gap) - cellWidth(displayText(labelText))

  const shownLabel = LabelForm.match(labelForm, {
    Name: () => label,
    Interval: ({ compact }) => (valueColumns(label) >= cellWidth(compactValue) ? label : compact),
  })

  const shownValue = displayText(lineWholeOr({ whole: value, compact: compactValue }, valueColumns(shownLabel)))
  const room = Number.max(columns - cellWidth(detailIndent) - cellWidth(gap) - cellWidth(shownValue), 1)

  const cut = LabelForm.match(labelForm, {
    Name: () => endEllipsis(displayText(shownLabel), room),
    Interval: () => wordsWithin(displayText(shownLabel), room),
  })

  return [
    run(detailIndent, "muted"),
    run(padEndToCells(cut, room), "muted"),
    run(gap, "muted"),
    run(shownValue, "text"),
  ]
}

export const treeLine: {
  (columns: number, names: SharedIdNames): (row: TreeRow) => Row
  (row: TreeRow, columns: number, names: SharedIdNames): Row
} = Function.dual(3, (row: TreeRow, columns: number, names: SharedIdNames): Row =>
  TreeRow.$match(row, {
    Metric: ({ view, expandable, expanded }) => metricLine(view, markerOf(expandable, expanded), columns, names),
    Detail: ({ detail }) => detailLine(detail, columns),
  }),
)

export type Source = {
  readonly client: Option.Option<ClientInfo>
  readonly interval: MetricsFacts["interval"]
  readonly lastPoll: MetricsFacts["lastPoll"]
}

const kindNames = {
  Counter: "counter",
  Gauge: "gauge",
  Histogram: "histogram",
  Frequency: "frequency",
  Summary: "summary",
} as const satisfies Record<MetricView["type"], string>

const copied = (name: string, text: string) => Option.some({ name, text })

const typeLines = (view: MetricView, columns: number) =>
  Array.map(
    wrapSegments(
      [
        view.type,
        ...view.unit.pipe(
          Option.map((unit) => `unit ${unit}`),
          Option.toArray,
        ),
        wrappedWholeOr({ whole: view.headline, compact: view.compactHeadline }, columns),
      ],
      columns,
    ),
    (line) => Details.text(line, "text", copied(view.id, view.headline)),
  )

const inUnit = (view: MetricView, text: string) =>
  Option.match(view.unit, { onNone: () => text, onSome: (unit) => `${text} ${unit}` })

const rankValueIn = (view: MetricView, quantile: number, notation: Notation) =>
  RankBucket.$match(rankBucket(view.buckets, quantile), {
    NoObservations: () => "n/a",
    InBucket: ({ bucket }) => inUnit(view, bucketLabelIn(notation)(bucket)),
  })

const quantileFact = (view: MetricView, label: string, value: string, copy: string) =>
  Details.fact(label, value, copied(`${label} of ${view.id}`, copy))

const rankNotation = (view: MetricView, columns: number): Notation =>
  Array.every(RankQuantiles, (quantile) => cellWidth(rankValueIn(view, quantile, "whole")) <= columns)
    ? "whole"
    : "compact"

const rankLines = (
  view: MetricView,
  quantile: number,
  notation: Notation,
  columns: number,
): ReadonlyArray<Details.DetailLine> => {
  const label = quantileLabel(quantile)
  const value = rankValueIn(view, quantile, notation)
  const copy = rankValueIn(view, quantile, "whole")

  return cellWidth(value) <= columns - Details.mostFactLabelCells(columns)
    ? [quantileFact(view, label, value, copy)]
    : Array.map(wrapSegments([`${label} ${value}`], columns), (line) =>
        Details.text(line, "text", copied(`${label} of ${view.id}`, copy)),
      )
}

const histogramQuantiles = (view: MetricView, columns: number) => {
  const notation = rankNotation(view, columns - Details.mostFactLabelCells(columns))

  return [
    ...Array.flatMap(RankQuantiles, (quantile) => rankLines(view, quantile, notation, columns)),
    Details.text("nearest-rank buckets, not values", "muted"),
    Details.text(
      lineWholeOr(
        inBothForms(
          (format) => `of ${format(Number.sumAll(Array.map(view.buckets, (bucket) => bucket.count)))} observations`,
        ),
        columns,
      ),
      "muted",
    ),
    Details.text("since client start", "muted"),
    ...Array.map(roundedBoundsNote(view.buckets, notation), (note) => Details.text(note, "muted")),
  ]
}

const reportedQuantiles = (series: Option.Option<SeriesHistory>) =>
  series.pipe(
    Option.filter(SeriesHistory.isAnyOf(["Summary"])),
    Option.flatMap((summary) => Array.last(summary.samples)),
    Option.match({ onNone: () => [], onSome: (sample) => sample.quantiles }),
  )

const summaryQuantiles = (view: MetricView, series: Option.Option<SeriesHistory>, columns: number) => [
  ...series.pipe(
    reportedQuantiles,
    Array.map(({ quantile, value }) =>
      Option.match(value, {
        onNone: () => quantileFact(view, quantileLabel(quantile), "n/a", "n/a"),
        onSome: (reported) =>
          quantileFact(
            view,
            quantileLabel(quantile),
            lineWholeOr(
              inBothForms((format) => inUnit(view, format(reported))),
              columns - Details.mostFactLabelCells(columns),
            ),
            inUnit(view, formatNumber(reported)),
          ),
      }),
    ),
  ),
  Details.text("client-reported quantiles", "muted"),
  Details.text("over the client's own window", "muted"),
  Details.text("its size is not reported", "muted"),
  Details.text("count, sum, min, max: lifetime", "muted"),
]

const noQuantiles = (view: MetricView) => [Details.text(`A ${kindNames[view.type]} has no quantiles.`, "muted")]

const quantileLines = (view: MetricView, series: Option.Option<SeriesHistory>, columns: number) =>
  ({
    Counter: () => noQuantiles(view),
    Gauge: () => noQuantiles(view),
    Frequency: () => noQuantiles(view),
    Histogram: () => histogramQuantiles(view, columns),
    Summary: () => summaryQuantiles(view, series, columns),
  })[view.type]()

type CompactQuantiles = {
  readonly lines: ReadonlyArray<string>
  readonly note: ReadonlyArray<string>
}

const noCompactQuantiles: CompactQuantiles = { lines: [], note: [] }

const summarySegments = (view: MetricView, series: Option.Option<SeriesHistory>, format: Format) =>
  series.pipe(
    reportedQuantiles,
    Array.map(({ quantile, value }) =>
      Option.match(value, {
        onNone: () => `${quantileLabel(quantile)} n/a`,
        onSome: (reported) => `${quantileLabel(quantile)} ${inUnit(view, format(reported))}`,
      }),
    ),
  )

const rankSegmentsIn = (view: MetricView, notation: Notation) =>
  Array.map(RankQuantiles, (quantile) => `${quantileLabel(quantile)} ${rankValueIn(view, quantile, notation)}`)

const compactQuantiles = (view: MetricView, series: Option.Option<SeriesHistory>, columns: number): CompactQuantiles =>
  ({
    Counter: () => noCompactQuantiles,
    Gauge: () => noCompactQuantiles,
    Frequency: () => noCompactQuantiles,
    Histogram: () => ({
      lines: wrappedInForms(
        { whole: rankSegmentsIn(view, "whole"), compact: rankSegmentsIn(view, "compact") },
        columns,
      ),
      note: ["nearest-rank buckets, not values"],
    }),
    Summary: () => ({
      lines: wrappedInForms(
        {
          whole: summarySegments(view, series, formatNumber),
          compact: summarySegments(view, series, formatCompactNumber),
        },
        columns,
      ),
      note: ["client-reported over its window"],
    }),
  })[view.type]()

const chartsShows = (view: MetricView) =>
  ({
    Counter: "rate history",
    Gauge: "value history",
    Frequency: "distribution, history",
    Histogram: "distribution, history",
    Summary: "distribution, history",
  })[view.type]

const tagLines = (view: MetricView) =>
  Array.match(view.tags, {
    onEmpty: () => [Details.text("none", "muted")],
    onNonEmpty: (tags) => Array.map(tags, (tag) => Details.fact(tag.label, tag.value, copied(tag.label, tag.value))),
  })

const sourceText = (source: Source) =>
  Array.join(
    [
      ...source.client.pipe(
        Option.map((client) => client.name),
        Option.toArray,
      ),
      intervalText(source.interval),
    ],
    " · ",
  )

const descriptionLine = (view: MetricView) =>
  Option.match(view.description, {
    onNone: () => Details.text("No description", "muted"),
    onSome: (description) => Details.text(description, "text", copied(`the description of ${view.id}`, description)),
  })

export const metricDetails: {
  (series: Option.Option<SeriesHistory>, source: Source, columns: number): (view: MetricView) => Details.DetailsView
  (view: MetricView, series: Option.Option<SeriesHistory>, source: Source, columns: number): Details.DetailsView
} = Function.dual(
  4,
  (view: MetricView, series: Option.Option<SeriesHistory>, source: Source, columns: number): Details.DetailsView => ({
    title: "Selected metric",
    full: [
      Details.title(view.id, "text", copied(`the ID of ${view.id}`, view.id)),
      ...typeLines(view, columns),
      descriptionLine(view),
      ...Details.group("Tags", tagLines(view)),
      ...Details.group("Quantiles", quantileLines(view, series, columns)),
      ...Details.group("Source", [
        Details.text(sourceText(source)),
        ...source.lastPoll.pipe(
          lastPollText,
          Array.map((text) => Details.text(text, "muted")),
        ),
        Details.DetailLine.Hint({ text: chartsShows(view), command: CommandMap.view_next, action: "Charts" }),
      ]),
    ],
    summary: [
      { line: Details.title(view.id), rank: 0 },
      ...Array.map(typeLines(view, columns), (line, index) => ({ line, rank: 1 + index / 10 })),
      ...Array.map(compactQuantiles(view, series, columns).lines, (text, index) => ({
        line: Details.text(text),
        rank: 2 + index / 10,
      })),
      ...Array.map(compactQuantiles(view, series, columns).note, (text) => ({
        line: Details.text(text, "muted"),
        rank: 3,
      })),
      { line: Details.text(sourceText(source), "muted"), rank: 4 },
    ],
  }),
)

export const noMetricDetails: Details.DetailsView = {
  title: "Selected metric",
  full: [Details.text("No metric selected.", "muted")],
  summary: [{ line: Details.text("No metric selected.", "muted"), rank: 0 }],
}

export const treeDetailsRows = (context: MetricsFacts) => detailsArea(treeSplit(context)).rows

export const treeDetails = (context: MetricsFacts) =>
  Option.match(selectedView(context), {
    onNone: () => noMetricDetails,
    onSome: (view) =>
      metricDetails(
        view,
        Record.get(context.history, view.key),
        { client: polledClient(context), interval: context.interval, lastPoll: context.lastPoll },
        detailsArea(treeSplit(context)).columns,
      ),
  })

export type MetricsTreePane = {
  readonly layout: Split
  readonly summary: PollingSummary
  readonly rows: ReadonlyArray<TreeRow>
  readonly cursor: number
  readonly window: RowWindow
  readonly names: SharedIdNames
  readonly details: Details.DetailsView
  readonly detailsTop: number
  readonly detailsCursor: Option.Option<number>
}

export type TreeView = {
  readonly treeScroll: number
  readonly details: Details.LineCursor
}

export const metricsTreePane: {
  (view: TreeView): (context: MetricsFacts) => MetricsTreePane
  (context: MetricsFacts, view: TreeView): MetricsTreePane
} = Function.dual(2, (context: MetricsFacts, view: TreeView): MetricsTreePane => {
  const layout = treeSplit(context)
  const rows = rowsOf(context)
  const shown = Array.take(Array.drop(rows, view.treeScroll), metricRows(layout))
  const details = treeDetails(context)
  const cursor = cursorIndex(rows, context.cursor)

  return {
    layout,
    summary: pollingSummary(context),
    rows: shown,
    cursor: cursor - view.treeScroll,
    window: {
      first: view.treeScroll,
      shown: shown.length,
      total: rows.length,
      selected: Array.isReadonlyArrayEmpty(rows) ? Option.none() : Option.some(cursor),
    },
    names: treeNames(
      context.views,
      Array.flatMap(shown, (row) => (TreeRow.$is("Metric")(row) ? [row.view] : [])),
      inside(layout.main, layout.roomy).columns,
    ),
    details,
    detailsTop: Details.shownOffset(view.details.top, details.full.length, treeDetailsRows(context)),
    detailsCursor: Details.cursorLine(view.details, details.full),
  }
})
