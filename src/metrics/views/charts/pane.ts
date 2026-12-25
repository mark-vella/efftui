import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Record from "effect/Record"

import type { Viewport } from "@efftui/app/scroll.ts"
import * as Run from "@efftui/metrics/Run.ts"
import * as Facts from "@efftui/metrics/facts.ts"
import { SeriesHistory } from "@efftui/metrics/history.ts"
import type { Format, MetricView } from "@efftui/metrics/metric-view.ts"
import * as Provenance from "@efftui/metrics/provenance.ts"
import { sharedIdNames } from "@efftui/metrics/series-names.ts"
import * as MetricsText from "@efftui/metrics/text.ts"
import { cellWidth, displayText } from "@efftui/ui/display-text.ts"
import * as LayoutBudget from "@efftui/ui/layout-budget.ts"
import type { RowWindow } from "@efftui/ui/overflow.ts"

import { listLayout, listRow } from "./ChartsLayout.ts"
import * as MetricChart from "./MetricChart.ts"

const isNone = MetricChart.Distribution.$is("None")

const muted = (line: string): Run.Row => [Run.run(line, "muted")]

const withUnit = (view: MetricView, value: string) =>
  Option.match(view.unit, { onNone: () => value, onSome: (unit) => `${value} ${unit}` })

const fitted = (columns: number, text: (format: Format) => string) =>
  MetricsText.wrappedWholeOr(MetricsText.inBothForms(text), columns)

const headlineIn = (view: MetricView, columns: number) =>
  MetricsText.wrappedWholeOr({ whole: view.headline, compact: view.compactHeadline }, columns)

const lifetime = (view: MetricView, prefix: string, columns: number) =>
  Option.match(view.observations, {
    onNone: () => [],
    onSome: (observations) => [
      fitted(columns, (format) => `${prefix}count ${format(observations.count)}`),
      fitted(columns, (format) => `sum ${withUnit(view, format(observations.sum))}`),
      ...(observations.count === 0
        ? []
        : [
            fitted(columns, (format) => `min ${withUnit(view, format(observations.min))}`),
            fitted(columns, (format) => `max ${withUnit(view, format(observations.max))}`),
          ]),
    ],
  })

const perSecond = (view: MetricView, rate: number, format: Format) => `${withUnit(view, format(rate))}/s`

const counterFigures = (view: MetricView, maybeSeries: Option.Option<SeriesHistory>, columns: number) => {
  const rates = MetricChart.counterRates(
    Function.pipe(
      maybeSeries,
      Option.filter(SeriesHistory.isAnyOf(["Counter"])),
      Option.match({
        onNone: () => [],
        onSome: (counter) => counter.samples,
      }),
    ),
  )

  return [
    `count ${headlineIn(view, columns)}`,
    ...rates.last.pipe(
      Option.map((rate) => fitted(columns, (format) => `${perSecond(view, rate.value, format)} last interval`)),
      Option.toArray,
    ),
    ...rates.overall.pipe(
      Option.map((overall) =>
        fitted(
          columns,
          (format) => `${perSecond(view, overall.perSecond, format)} over ${MetricsText.spanText(overall.over)}`,
        ),
      ),
      Option.toArray,
    ),
  ]
}

const gaugeFigures = (view: MetricView, maybeSeries: Option.Option<SeriesHistory>, columns: number) => {
  const values = maybeSeries.pipe(
    Option.filter(SeriesHistory.isAnyOf(["Gauge"])),
    Option.match({
      onNone: () => [],
      onSome: (gauge) => Array.map(gauge.samples, (sample) => sample.value),
    }),
  )

  return [
    `value ${headlineIn(view, columns)}`,
    ...Array.match(values, {
      onEmpty: () => [],
      onNonEmpty: (some) => [
        fitted(columns, (format) => `polled min ${format(Array.min(some, Number.Order))}`),
        fitted(columns, (format) => `polled max ${format(Array.max(some, Number.Order))}`),
        fitted(columns, (format) => `mean ${format(MetricChart.meanWithinRange(some))} of ${some.length} polls`),
      ],
    }),
  ]
}

const frequencyFigures = (view: MetricView, maybeSeries: Option.Option<SeriesHistory>, columns: number) => [
  `${headlineIn(view, columns)} occurrences`,
  ...maybeSeries.pipe(
    Option.filter(SeriesHistory.isAnyOf(["Frequency"])),
    Option.map((frequency) => `${frequency.occurrences.length} values`),
    Option.toArray,
  ),
  "since client start",
]

const figuresOf = (
  view: MetricView,
  maybeSeries: Option.Option<SeriesHistory>,
  columns: number,
): ReadonlyArray<string> =>
  ({
    Counter: () => counterFigures(view, maybeSeries, columns),
    Gauge: () => gaugeFigures(view, maybeSeries, columns),
    Frequency: () => frequencyFigures(view, maybeSeries, columns),
    Histogram: () => [...lifetime(view, "", columns), "since client start"],
    Summary: () => lifetime(view, "lifetime ", columns),
  })[view.type]()

const identitySegments = (view: MetricView, columns: number) => [
  displayText(view.id),
  view.type,
  ...Option.toArray(view.unit),
  headlineIn(view, columns),
]

const labelSegments = (view: MetricView) => [
  ...Array.map(view.tags, (tag) => displayText(MetricsText.tagText(tag))),
  ...view.description.pipe(Option.map(displayText), Option.toArray),
]

const wrapped = (segments: ReadonlyArray<string>, columns: number, ink: "text" | "muted"): ReadonlyArray<Run.Row> =>
  Array.map(MetricsText.wrapSegments(segments, columns), (line): Run.Row => [Run.run(line, ink)])

const wideHeader = (view: MetricView, maybeSeries: Option.Option<SeriesHistory>, columns: number) => [
  ...wrapped(identitySegments(view, columns), columns, "text"),
  ...wrapped(labelSegments(view), columns, "muted"),
  ...wrapped(figuresOf(view, maybeSeries, columns), columns, "text"),
]

const stackedHeader = (selected: Selected, columns: number): ReadonlyArray<Run.Row> => [
  ...wrapped(
    [selected.view.type, ...Option.toArray(selected.view.unit), headlineIn(selected.view, columns)],
    columns,
    "text",
  ),
  ...(isNone(selected.distribution)
    ? wrapped(figuresOf(selected.view, selected.series, columns), columns, "text")
    : []),
]

const captionFitting = (candidates: Array.NonEmptyReadonlyArray<string>, columns: number) =>
  Function.pipe(
    candidates,
    Array.findFirst((candidate) => cellWidth(candidate) <= columns),
    Option.getOrElse(() => Array.lastNonEmpty(candidates)),
  )

const unitCaption = (view: MetricView, name: string) =>
  Option.match(view.unit, { onNone: () => name, onSome: (unit) => `${name} (${unit})` })

type DistributionPlan = {
  readonly caption: Run.Row
  readonly body: ReadonlyArray<Run.Row>
  readonly anchor: number
}

const heading = (text: string): Run.Row => [Run.run(text, "heading")]

const planOf = (view: MetricView, distribution: MetricChart.Distribution, columns: number): DistributionPlan =>
  MetricChart.Distribution.$match(distribution, {
    None: (none) => ({ caption: heading("Distribution"), body: [muted(none.text)], anchor: 0 }),
    Waiting: (waiting) => ({
      caption: heading(unitCaption(view, "Distribution")),
      body: [muted(waiting.text)],
      anchor: 0,
    }),
    Bars: (bars) => ({
      caption: heading(captionFitting([`Distribution · ${bars.caption}`, unitCaption(view, "Distribution")], columns)),
      body: MetricChart.distributionLines(bars, columns, MetricsText.wrapSegments),
      anchor: bars.anchor,
    }),
  })

type Scrolled = {
  readonly pinned: ReadonlyArray<Run.Row>
  readonly body: ReadonlyArray<Run.Row>
  readonly anchor: number
  readonly rows: number
}

const windowOf = (scrolled: Scrolled): MetricChart.ScrolledWindow => ({
  anchor: scrolled.anchor,
  size:
    scrolled.pinned.length + scrolled.body.length <= scrolled.rows
      ? scrolled.body.length
      : Number.max(scrolled.rows - scrolled.pinned.length - 1, 1),
  total: scrolled.body.length,
})

const hintText = (above: number, below: number) =>
  Array.join([...(above > 0 ? [`↑ ${above} above`] : []), ...(below > 0 ? [`↓ ${below} below`] : [])], " · ")

const scrolledRows = (scrolled: Scrolled, offset: number): ReadonlyArray<Run.Row> => {
  const window = windowOf(scrolled)

  if (window.size >= window.total) {
    return [...scrolled.pinned, ...scrolled.body]
  }

  const start = MetricChart.scrolledStart({ ...window, offset })
  const below = window.total - start - window.size

  return [
    ...scrolled.pinned,
    ...Function.pipe(scrolled.body, Array.drop(start), Array.take(window.size)),
    muted(hintText(start, below)),
  ]
}

type Source = Option.Option<string>

export type FooterFacts = {
  readonly shown: number
  readonly points: number
  readonly kept: number
}

const footerSegments = (
  facts: FooterFacts,
  shown: { readonly state: Provenance.Freshness; readonly context: Facts.MetricsFacts; readonly source: Source },
) => [
  ...(facts.points > 0 ? [`newest ${facts.shown} of ${facts.points} points`] : []),
  `${facts.kept} polls kept`,
  ...Option.toArray(Provenance.freshnessText(shown.state)),
  ...shown.source.pipe(
    Option.map((name) => `client ${displayText(name)}`),
    Option.toArray,
  ),
  Provenance.intervalText(shown.context.interval),
  ...Provenance.lastPollText(shown.context.lastPoll),
]

const rowCells = (row: Run.Row) => Array.reduce(row, 0, (cells, part) => cells + cellWidth(part.text))

const longestFreshness = Provenance.Freshness.Stalled({ sinceLastReply: Option.some(Duration.hours(99)) })

const historyCaption = (history: MetricChart.History, columns: number): Run.Row => {
  const titled: Run.Row = [Run.run("History · ", "heading"), ...history.caption]

  return rowCells(titled) <= columns ? titled : history.caption
}

const withProvenance = (
  caption: Run.Row,
  below: { readonly message: string; readonly footer: ReadonlyArray<Run.Row>; readonly rows: number },
): ReadonlyArray<Run.Row> =>
  2 + below.footer.length <= below.rows ? [caption, muted(below.message), ...below.footer] : [caption, ...below.footer]

const historyRows = (
  history: MetricChart.History,
  drawn: {
    readonly kept: number
    readonly context: Facts.MetricsFacts
    readonly source: Source
    readonly viewport: Viewport
  },
): ReadonlyArray<Run.Row> => {
  const state = Facts.freshnessOf(drawn.context)
  const points = Array.reduce(history.lines, 0, (most, line) => Number.max(most, line.points.length))

  const footerFor = (shown: number, freshness: Provenance.Freshness) =>
    wrapped(
      footerSegments(
        { shown, points, kept: drawn.kept },
        { state: freshness, context: drawn.context, source: drawn.source },
      ),
      drawn.viewport.columns,
      "muted",
    )

  const footerRows = footerFor(points, longestFreshness).length
  const plotRows = drawn.viewport.rows - 1 - footerRows

  const caption = historyCaption(history, drawn.viewport.columns)

  if (points === 0) {
    return withProvenance(caption, { message: history.empty, footer: footerFor(0, state), rows: drawn.viewport.rows })
  }

  if (plotRows < MetricChart.fewestHistoryRows) {
    return withProvenance(caption, {
      message: "History needs more rows.",
      footer: footerFor(0, state),
      rows: drawn.viewport.rows,
    })
  }

  const plot = MetricChart.plotHistory(
    history,
    { columns: drawn.viewport.columns, rows: plotRows },
    drawn.context.lastPoll,
  )

  const footer = footerFor(plot.mostDrawn, state)

  return [caption, ...plot.rows, ...footer, ...Array.makeBy(footerRows - footer.length, (): Run.Row => [])]
}

export type ChartDetails = {
  readonly title: string
  readonly header: ReadonlyArray<Run.Row>
  readonly distribution: ReadonlyArray<Run.Row>
  readonly history: ReadonlyArray<Run.Row>
}

const historyFloor = 1 + 4 + 2

const fewestDistributionRows = 1 + 3 + 1

type Selected = {
  readonly view: MetricView
  readonly series: Option.Option<SeriesHistory>
  readonly distribution: MetricChart.Distribution
  readonly history: Option.Option<MetricChart.History>
}

const selectedOf = (context: Facts.MetricsFacts): Option.Option<Selected> =>
  Option.map(Facts.selectedView(context), (view) => {
    const maybeSeries = Record.get(context.history, view.key)

    return {
      view,
      series: maybeSeries,
      distribution: Option.match(maybeSeries, {
        onNone: () => MetricChart.Distribution.Waiting({ text: "Waiting for the first poll." }),
        onSome: (recorded) => MetricChart.distributionOf(view, recorded),
      }),
      history: Option.map(maybeSeries, (recorded) => MetricChart.historyOf(view, recorded)),
    }
  })

type Budget = {
  readonly header: ReadonlyArray<Run.Row>
  readonly blanks: boolean
  readonly scrolled: Scrolled
  readonly history: Viewport
}

const pinnedHeader = (header: ReadonlyArray<Run.Row>, plan: DistributionPlan, area: Viewport): Budget => {
  const natural = 1 + plan.body.length
  const blanks = area.rows - header.length - 2 >= fewestDistributionRows + historyFloor
  const rest = area.rows - header.length - (blanks ? 2 : 0)
  const distributionRowsShown = Number.min(natural, Number.max(rest - historyFloor - 1, fewestDistributionRows))

  return {
    header,
    blanks,
    scrolled: {
      pinned: [plan.caption],
      body: plan.body,
      anchor: plan.anchor,
      rows: Number.max(Number.min(distributionRowsShown, rest), 0),
    },
    history: { columns: area.columns, rows: Number.max(rest - distributionRowsShown, 0) },
  }
}

const headerScrolled = (header: ReadonlyArray<Run.Row>, plan: DistributionPlan, rows: number): Scrolled => ({
  pinned: [],
  body: [...header, plan.caption, ...plan.body],
  anchor: 0,
  rows,
})

const scrolledHeader = (header: ReadonlyArray<Run.Row>, plan: DistributionPlan, area: Viewport): Budget => {
  const upperRows = Number.max(area.rows - historyFloor, 0)

  return {
    header: [],
    blanks: false,
    scrolled: headerScrolled(header, plan, upperRows),
    history: { columns: area.columns, rows: area.rows - upperRows },
  }
}

const fewestShownOf = (plan: DistributionPlan) => Number.min(1 + plan.body.length, fewestDistributionRows)

const besideBudget = (selected: Selected, area: Viewport): Budget => {
  const header = wideHeader(selected.view, selected.series, area.columns)
  const plan = planOf(selected.view, selected.distribution, area.columns)

  return header.length + fewestShownOf(plan) + historyFloor <= area.rows
    ? pinnedHeader(header, plan, area)
    : scrolledHeader(header, plan, area)
}

const stackedBudget = (selected: Selected, areas: { readonly left: Viewport; readonly history: Viewport }): Budget => {
  const header = stackedHeader(selected, areas.left.columns)
  const plan = planOf(selected.view, selected.distribution, areas.left.columns)
  const pinned = header.length + fewestShownOf(plan) <= areas.left.rows

  return {
    header: pinned ? header : [],
    blanks: false,
    scrolled: pinned
      ? { pinned: [plan.caption], body: plan.body, anchor: plan.anchor, rows: areas.left.rows - header.length }
      : headerScrolled(header, plan, areas.left.rows),
    history: areas.history,
  }
}

const budgetOf = (selected: Selected, layout: LayoutBudget.ChartsSplit): Budget =>
  LayoutBudget.ChartsSplit.$match(layout, {
    Beside: (beside) => besideBudget(selected, LayoutBudget.inside(beside.details, beside.roomy)),
    Stacked: (stacked) =>
      stackedBudget(selected, {
        left: LayoutBudget.inside(stacked.distribution, false),
        history: LayoutBudget.inside(stacked.history, false),
      }),
  })

export const chartDetailsWindow = (context: Facts.MetricsFacts): Option.Option<MetricChart.ScrolledWindow> =>
  Option.map(selectedOf(context), (selected) => windowOf(budgetOf(selected, Facts.chartsSplitOf(context)).scrolled))

const sourceOf = (context: Facts.MetricsFacts, layout: LayoutBudget.ChartsSplit): Source =>
  LayoutBudget.ChartsSplit.$match(layout, {
    Beside: () => Option.none(),
    Stacked: () => Option.map(Facts.polledClient(context), (client) => client.name),
  })

const chartDetails = (
  context: Facts.MetricsFacts,
  shown: { readonly layout: LayoutBudget.ChartsSplit; readonly selected: Selected; readonly detailsOffset: number },
): ChartDetails => {
  const budget = budgetOf(shown.selected, shown.layout)
  const kept = Option.match(shown.selected.series, { onNone: () => 0, onSome: MetricChart.keptPolls })
  const blank: ReadonlyArray<Run.Row> = budget.blanks ? [[]] : []
  const maybeSource = sourceOf(context, shown.layout)

  return {
    title: LayoutBudget.ChartsSplit.$match(shown.layout, {
      Beside: () => `${displayText(shown.selected.view.id)} · ${shown.selected.view.type}`,
      Stacked: () => displayText(shown.selected.view.id),
    }),
    header: [...budget.header, ...blank],
    distribution: [...scrolledRows(budget.scrolled, shown.detailsOffset), ...blank],
    history: Option.match(shown.selected.history, {
      onNone: () =>
        withProvenance([Run.run("History", "heading")], {
          message: "Waiting for the first poll.",
          footer: wrapped(
            footerSegments(
              { shown: 0, points: 0, kept: 0 },
              { state: Facts.freshnessOf(context), context, source: maybeSource },
            ),
            budget.history.columns,
            "muted",
          ),
          rows: budget.history.rows,
        }),
      onSome: (history) => historyRows(history, { kept, context, source: maybeSource, viewport: budget.history }),
    }),
  }
}

export type ChartsPane = {
  readonly layout: LayoutBudget.ChartsSplit
  readonly summary: Facts.PollingSummary
  readonly list: ReadonlyArray<{ readonly key: string; readonly row: Run.Row }>
  readonly cursor: number
  readonly window: RowWindow
  readonly details: Option.Option<ChartDetails>
}

const listColumns = LayoutBudget.ChartsSplit.$match({
  Beside: (beside) => LayoutBudget.inside(beside.list, beside.roomy).columns,
  Stacked: (stacked) => LayoutBudget.inside(stacked.list, false).columns,
})

export type ChartsView = {
  readonly chartsScroll: number
  readonly details: number
}

export const chartsPane: {
  (view: ChartsView): (context: Facts.MetricsFacts) => ChartsPane
  (context: Facts.MetricsFacts, view: ChartsView): ChartsPane
} = Function.dual(2, (context: Facts.MetricsFacts, view: ChartsView): ChartsPane => {
  const layout = Facts.chartsSplitOf(context)
  const columns = listLayout(listColumns(layout))

  const shown = Function.pipe(
    context.views,
    Array.drop(view.chartsScroll),
    Array.take(LayoutBudget.chartListRows(layout)),
  )

  const selected = Facts.selectedIndex(context)
  const names = sharedIdNames(context.views, { shown, roomOf: () => columns.nameWidth })

  const trendOfView = (metric: MetricView) =>
    Function.pipe(
      context.history,
      Record.get(metric.key),
      Option.match({ onNone: () => [], onSome: MetricChart.trendOf }),
    )

  return {
    layout,
    summary: Facts.pollingSummary(context),
    list: Array.map(shown, (metric) => ({
      key: metric.key,
      row: listRow(metric, {
        trend: trendOfView(metric),
        layout: columns,
        name: Function.pipe(names, Record.get(metric.key), Option.map(Run.rowText)),
      }),
    })),
    cursor: selected - view.chartsScroll,
    window: {
      first: view.chartsScroll,
      shown: shown.length,
      total: context.views.length,
      selected: Array.isReadonlyArrayEmpty(context.views) ? Option.none() : Option.some(selected),
    },
    details: Option.map(selectedOf(context), (chosen) =>
      chartDetails(context, { layout, selected: chosen, detailsOffset: view.details }),
    ),
  }
})
