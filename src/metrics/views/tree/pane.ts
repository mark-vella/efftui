import * as Array from "effect/Array"
import type * as DateTime from "effect/DateTime"
import type * as Duration from "effect/Duration"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Record from "effect/Record"

import type { ClientInfo } from "@efftui/devtools/domain.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import { run } from "@efftui/metrics/Run.ts"
import type { Row } from "@efftui/metrics/Run.ts"
import * as Facts from "@efftui/metrics/facts.ts"
import { SeriesHistory } from "@efftui/metrics/history.ts"
import * as MetricView from "@efftui/metrics/metric-view.ts"
import { intervalText, lastPollText } from "@efftui/metrics/provenance.ts"
import * as SeriesNames from "@efftui/metrics/series-names.ts"
import * as MetricsText from "@efftui/metrics/text.ts"
import { cursorIndex, TreeRow } from "@efftui/metrics/tree.ts"
import * as Details from "@efftui/ui/details.ts"
import * as DisplayText from "@efftui/ui/display-text.ts"
import * as LayoutBudget from "@efftui/ui/layout-budget.ts"
import type { RowWindow } from "@efftui/ui/overflow.ts"

const isMetric = TreeRow.$is("Metric")

const markerOf = (expandable: boolean, expanded: boolean) => {
  if (!expandable) {
    return "·"
  }

  return expanded ? "▾" : "▸"
}

const gap = "  "

const widthOf = (row: Row) => Array.reduce(row, 0, (cells, part) => cells + DisplayText.cellWidth(part.text))

const padded = (row: Row, columns: number): Row => {
  const used = widthOf(row)

  return used >= columns ? row : [...row, run(" ".repeat(columns - used), "muted")]
}

const fewestNameCells = 6

const leadOf = (view: MetricView.MetricView, marker: string): Row => [
  run(`${marker} `, "muted"),
  run(`${MetricView.typeGlyphs[view.type]} `, "kind"),
]

const headlineIn = (view: MetricView.MetricView, columns: number) => {
  const leadCells = widthOf(leadOf(view, "·"))

  const fits = (headline: string) =>
    columns - leadCells - DisplayText.cellWidth(gap) - DisplayText.cellWidth(headline) >= fewestNameCells

  return fits(view.headline) ? view.headline : view.compactHeadline
}

const nameRoom = (view: MetricView.MetricView, columns: number) =>
  Number.max(
    columns -
      widthOf(leadOf(view, "·")) -
      DisplayText.cellWidth(gap) -
      DisplayText.cellWidth(headlineIn(view, columns)),
    1,
  )

export const treeNames: {
  (room: {
    readonly shown: ReadonlyArray<MetricView.MetricView>
    readonly columns: number
  }): (views: ReadonlyArray<MetricView.MetricView>) => SeriesNames.SharedIdNames
  (
    views: ReadonlyArray<MetricView.MetricView>,
    room: { readonly shown: ReadonlyArray<MetricView.MetricView>; readonly columns: number },
  ): SeriesNames.SharedIdNames
} = Function.dual(
  2,
  (
    views: ReadonlyArray<MetricView.MetricView>,
    room: { readonly shown: ReadonlyArray<MetricView.MetricView>; readonly columns: number },
  ): SeriesNames.SharedIdNames =>
    SeriesNames.sharedIdNames(views, { shown: room.shown, roomOf: (view) => nameRoom(view, room.columns) }),
)

const metricLine = (
  view: MetricView.MetricView,
  drawn: { readonly marker: string; readonly columns: number; readonly names: SeriesNames.SharedIdNames },
): Row => {
  const room = nameRoom(view, drawn.columns)

  const name = Function.pipe(
    drawn.names,
    Record.get(view.key),
    Option.getOrElse(() => SeriesNames.plainName(view, room)),
  )

  return [
    ...leadOf(view, drawn.marker),
    ...padded(name, room),
    run(gap, "muted"),
    run(headlineIn(view, drawn.columns), "text"),
  ]
}

const detailIndent = "      "

const detailLine = (detail: MetricView.DetailRow, columns: number): Row => {
  const valueColumns = (labelText: string) =>
    columns -
    DisplayText.cellWidth(detailIndent) -
    DisplayText.cellWidth(gap) -
    DisplayText.cellWidth(DisplayText.displayText(labelText))

  const shownLabel = MetricView.LabelForm.match(detail.labelForm, {
    Name: () => detail.label,
    Interval: (interval) =>
      valueColumns(detail.label) >= DisplayText.cellWidth(detail.compactValue) ? detail.label : interval.compact,
  })

  const shownValue = DisplayText.displayText(
    MetricsText.lineWholeOr({ whole: detail.value, compact: detail.compactValue }, valueColumns(shownLabel)),
  )

  const room = Number.max(
    columns - DisplayText.cellWidth(detailIndent) - DisplayText.cellWidth(gap) - DisplayText.cellWidth(shownValue),
    1,
  )

  const cut = MetricView.LabelForm.match(detail.labelForm, {
    Name: () => DisplayText.endEllipsis(DisplayText.displayText(shownLabel), room),
    Interval: () => MetricsText.wordsWithin(DisplayText.displayText(shownLabel), room),
  })

  return [
    run(detailIndent, "muted"),
    run(DisplayText.padEndToCells(cut, room), "muted"),
    run(gap, "muted"),
    run(shownValue, "text"),
  ]
}

export const treeLine: {
  (columns: number, names: SeriesNames.SharedIdNames): (row: TreeRow) => Row
  (row: TreeRow, columns: number, names: SeriesNames.SharedIdNames): Row
} = Function.dual(3, (row: TreeRow, columns: number, names: SeriesNames.SharedIdNames): Row =>
  TreeRow.$match(row, {
    Metric: (metric) =>
      metricLine(metric.view, { marker: markerOf(metric.expandable, metric.expanded), columns, names }),
    Detail: (detailRow) => detailLine(detailRow.detail, columns),
  }),
)

export type Source = {
  readonly client: Option.Option<ClientInfo>
  readonly interval: Duration.Duration
  readonly lastPoll: Option.Option<DateTime.Utc>
}

const kindNames = {
  Counter: "counter",
  Gauge: "gauge",
  Histogram: "histogram",
  Frequency: "frequency",
  Summary: "summary",
} as const satisfies Record<MetricView.MetricView["type"], string>

const copied = (name: string, text: string) => Option.some({ name, text })

const typeLines = (view: MetricView.MetricView, columns: number) =>
  Array.map(
    MetricsText.wrapSegments(
      [
        view.type,
        ...view.unit.pipe(
          Option.map((unit) => `unit ${unit}`),
          Option.toArray,
        ),
        MetricsText.wrappedWholeOr({ whole: view.headline, compact: view.compactHeadline }, columns),
      ],
      columns,
    ),
    (line) => Details.text(line, "text", copied(view.id, view.headline)),
  )

const inUnit = (view: MetricView.MetricView, text: string) =>
  Option.match(view.unit, { onNone: () => text, onSome: (unit) => `${text} ${unit}` })

const rankValueIn = (view: MetricView.MetricView, quantile: number, notation: MetricView.Notation) =>
  MetricView.RankBucket.$match(MetricView.rankBucket(view.buckets, quantile), {
    NoObservations: () => "n/a",
    InBucket: (inBucket) => inUnit(view, Function.pipe(inBucket.bucket, MetricView.bucketLabelIn(notation))),
  })

const quantileFact = (
  view: MetricView.MetricView,
  fact: { readonly label: string; readonly value: string; readonly copy: string },
) => Details.fact(fact.label, fact.value, copied(`${fact.label} of ${view.id}`, fact.copy))

const rankNotation = (view: MetricView.MetricView, columns: number): MetricView.Notation =>
  Array.every(
    MetricView.RankQuantiles,
    (quantile) => DisplayText.cellWidth(rankValueIn(view, quantile, "whole")) <= columns,
  )
    ? "whole"
    : "compact"

const rankLines = (
  view: MetricView.MetricView,
  asked: { readonly quantile: number; readonly notation: MetricView.Notation; readonly columns: number },
): ReadonlyArray<Details.DetailLine> => {
  const label = MetricView.quantileLabel(asked.quantile)
  const value = rankValueIn(view, asked.quantile, asked.notation)
  const copy = rankValueIn(view, asked.quantile, "whole")

  return DisplayText.cellWidth(value) <= asked.columns - Details.mostFactLabelCells(asked.columns)
    ? [quantileFact(view, { label, value, copy })]
    : Array.map(MetricsText.wrapSegments([`${label} ${value}`], asked.columns), (line) =>
        Details.text(line, "text", copied(`${label} of ${view.id}`, copy)),
      )
}

const histogramQuantiles = (view: MetricView.MetricView, columns: number) => {
  const notation = rankNotation(view, columns - Details.mostFactLabelCells(columns))

  return [
    ...Array.flatMap(MetricView.RankQuantiles, (quantile) => rankLines(view, { quantile, notation, columns })),
    Details.text("nearest-rank buckets, not values", "muted"),
    Details.text(
      MetricsText.lineWholeOr(
        MetricsText.inBothForms(
          (format) => `of ${format(Number.sumAll(Array.map(view.buckets, (bucket) => bucket.count)))} observations`,
        ),
        columns,
      ),
      "muted",
    ),
    Details.text("since client start", "muted"),
    ...Array.map(MetricView.roundedBoundsNote(view.buckets, notation), (note) => Details.text(note, "muted")),
  ]
}

const reportedQuantiles = (maybeSeries: Option.Option<SeriesHistory>) =>
  maybeSeries.pipe(
    Option.filter(SeriesHistory.isAnyOf(["Summary"])),
    Option.flatMap((summary) => Array.last(summary.samples)),
    Option.match({ onNone: () => [], onSome: (sample) => sample.quantiles }),
  )

const summaryQuantiles = (view: MetricView.MetricView, maybeSeries: Option.Option<SeriesHistory>, columns: number) => [
  ...maybeSeries.pipe(
    reportedQuantiles,
    Array.map((atQuantile) =>
      Option.match(atQuantile.value, {
        onNone: () =>
          quantileFact(view, { label: MetricView.quantileLabel(atQuantile.quantile), value: "n/a", copy: "n/a" }),
        onSome: (reported) =>
          quantileFact(view, {
            label: MetricView.quantileLabel(atQuantile.quantile),
            value: MetricsText.lineWholeOr(
              MetricsText.inBothForms((format) => inUnit(view, format(reported))),
              columns - Details.mostFactLabelCells(columns),
            ),
            copy: inUnit(view, MetricView.formatNumber(reported)),
          }),
      }),
    ),
  ),
  Details.text("client-reported quantiles", "muted"),
  Details.text("over the client's own window", "muted"),
  Details.text("its size is not reported", "muted"),
  Details.text("count, sum, min, max: lifetime", "muted"),
]

const noQuantiles = (view: MetricView.MetricView) => [
  Details.text(`A ${kindNames[view.type]} has no quantiles.`, "muted"),
]

const quantileLines = (view: MetricView.MetricView, maybeSeries: Option.Option<SeriesHistory>, columns: number) =>
  ({
    Counter: () => noQuantiles(view),
    Gauge: () => noQuantiles(view),
    Frequency: () => noQuantiles(view),
    Histogram: () => histogramQuantiles(view, columns),
    Summary: () => summaryQuantiles(view, maybeSeries, columns),
  })[view.type]()

type CompactQuantiles = {
  readonly lines: ReadonlyArray<string>
  readonly note: ReadonlyArray<string>
}

const noCompactQuantiles: CompactQuantiles = { lines: [], note: [] }

const summarySegments = (
  view: MetricView.MetricView,
  maybeSeries: Option.Option<SeriesHistory>,
  format: MetricView.Format,
) =>
  maybeSeries.pipe(
    reportedQuantiles,
    Array.map((atQuantile) =>
      Option.match(atQuantile.value, {
        onNone: () => `${MetricView.quantileLabel(atQuantile.quantile)} n/a`,
        onSome: (reported) => `${MetricView.quantileLabel(atQuantile.quantile)} ${inUnit(view, format(reported))}`,
      }),
    ),
  )

const rankSegmentsIn = (view: MetricView.MetricView, notation: MetricView.Notation) =>
  Array.map(
    MetricView.RankQuantiles,
    (quantile) => `${MetricView.quantileLabel(quantile)} ${rankValueIn(view, quantile, notation)}`,
  )

const compactQuantiles = (
  view: MetricView.MetricView,
  maybeSeries: Option.Option<SeriesHistory>,
  columns: number,
): CompactQuantiles =>
  ({
    Counter: () => noCompactQuantiles,
    Gauge: () => noCompactQuantiles,
    Frequency: () => noCompactQuantiles,
    Histogram: () => ({
      lines: MetricsText.wrappedInForms(
        { whole: rankSegmentsIn(view, "whole"), compact: rankSegmentsIn(view, "compact") },
        columns,
      ),
      note: ["nearest-rank buckets, not values"],
    }),
    Summary: () => ({
      lines: MetricsText.wrappedInForms(
        {
          whole: summarySegments(view, maybeSeries, MetricView.formatNumber),
          compact: summarySegments(view, maybeSeries, MetricView.formatCompactNumber),
        },
        columns,
      ),
      note: ["client-reported over its window"],
    }),
  })[view.type]()

const chartsShows = (view: MetricView.MetricView) =>
  ({
    Counter: "rate history",
    Gauge: "value history",
    Frequency: "distribution, history",
    Histogram: "distribution, history",
    Summary: "distribution, history",
  })[view.type]

const tagLines = (view: MetricView.MetricView) =>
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

const descriptionLine = (view: MetricView.MetricView) =>
  Option.match(view.description, {
    onNone: () => Details.text("No description", "muted"),
    onSome: (description) => Details.text(description, "text", copied(`the description of ${view.id}`, description)),
  })

export const metricDetails: {
  (
    maybeSeries: Option.Option<SeriesHistory>,
    source: Source,
    columns: number,
  ): (view: MetricView.MetricView) => Details.DetailsView
  (
    view: MetricView.MetricView,
    maybeSeries: Option.Option<SeriesHistory>,
    source: Source,
    columns: number,
  ): Details.DetailsView
} = Function.dual(
  4,
  (
    view: MetricView.MetricView,
    maybeSeries: Option.Option<SeriesHistory>,
    source: Source,
    columns: number,
  ): Details.DetailsView => ({
    title: "Selected metric",
    full: [
      Details.title(view.id, "text", copied(`the ID of ${view.id}`, view.id)),
      ...typeLines(view, columns),
      descriptionLine(view),
      ...Details.group("Tags", tagLines(view)),
      ...Details.group("Quantiles", quantileLines(view, maybeSeries, columns)),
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
      ...Array.map(compactQuantiles(view, maybeSeries, columns).lines, (text, index) => ({
        line: Details.text(text),
        rank: 2 + index / 10,
      })),
      ...Array.map(compactQuantiles(view, maybeSeries, columns).note, (text) => ({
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

export const treeDetailsRows = (context: Facts.MetricsFacts) => LayoutBudget.detailsArea(Facts.treeSplit(context)).rows

export const treeDetails = (context: Facts.MetricsFacts) =>
  Option.match(Facts.selectedView(context), {
    onNone: () => noMetricDetails,
    onSome: (view) =>
      metricDetails(
        view,
        Record.get(context.history, view.key),
        { client: Facts.polledClient(context), interval: context.interval, lastPoll: context.lastPoll },
        LayoutBudget.detailsArea(Facts.treeSplit(context)).columns,
      ),
  })

export type MetricsTreePane = {
  readonly layout: LayoutBudget.Split
  readonly summary: Facts.PollingSummary
  readonly rows: ReadonlyArray<TreeRow>
  readonly cursor: number
  readonly window: RowWindow
  readonly names: SeriesNames.SharedIdNames
  readonly details: Details.DetailsView
  readonly detailsTop: number
  readonly detailsCursor: Option.Option<number>
}

export type TreeView = {
  readonly treeScroll: number
  readonly details: Details.LineCursor
}

export const metricsTreePane: {
  (view: TreeView): (context: Facts.MetricsFacts) => MetricsTreePane
  (context: Facts.MetricsFacts, view: TreeView): MetricsTreePane
} = Function.dual(2, (context: Facts.MetricsFacts, view: TreeView): MetricsTreePane => {
  const layout = Facts.treeSplit(context)
  const rows = Facts.rowsOf(context)
  const shown = Function.pipe(rows, Array.drop(view.treeScroll), Array.take(LayoutBudget.metricRows(layout)))
  const details = treeDetails(context)
  const cursor = cursorIndex(rows, context.cursor)

  return {
    layout,
    summary: Facts.pollingSummary(context),
    rows: shown,
    cursor: cursor - view.treeScroll,
    window: {
      first: view.treeScroll,
      shown: shown.length,
      total: rows.length,
      selected: Array.isReadonlyArrayEmpty(rows) ? Option.none() : Option.some(cursor),
    },
    names: treeNames(context.views, {
      shown: Function.pipe(
        shown,
        Array.filter(isMetric),
        Array.map((row) => row.view),
      ),
      columns: LayoutBudget.inside(layout.main, layout.roomy).columns,
    }),
    details,
    detailsTop: Details.shownOffset(view.details.top, details.full.length, treeDetailsRows(context)),
    detailsCursor: Details.cursorLine(view.details, details.full),
  }
})
