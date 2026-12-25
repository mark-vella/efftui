import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Record from "effect/Record"

import type { Viewport } from "@efftui/app/scroll.ts"
import { rowText, run } from "@efftui/metrics/Run.ts"
import type { Row } from "@efftui/metrics/Run.ts"
import {
  chartsSplitOf,
  freshnessOf,
  polledClient,
  pollingSummary,
  selectedIndex,
  selectedView,
} from "@efftui/metrics/facts.ts"
import type { MetricsFacts, PollingSummary } from "@efftui/metrics/facts.ts"
import { SeriesHistory } from "@efftui/metrics/history.ts"
import type { Format, MetricView } from "@efftui/metrics/metric-view.ts"
import { Freshness, freshnessText, intervalText, lastPollText } from "@efftui/metrics/provenance.ts"
import { sharedIdNames } from "@efftui/metrics/series-names.ts"
import { inBothForms, spanText, tagText, wrappedWholeOr, wrapSegments } from "@efftui/metrics/text.ts"
import { cellWidth, displayText } from "@efftui/ui/display-text.ts"
import { chartListRows, ChartsSplit, inside } from "@efftui/ui/layout-budget.ts"
import type { RowWindow } from "@efftui/ui/overflow.ts"

import { listLayout, listRow } from "./ChartsLayout.ts"
import {
  counterRates,
  Distribution,
  distributionLines,
  distributionOf,
  fewestHistoryRows,
  historyOf,
  keptPolls,
  meanWithinRange,
  plotHistory,
  scrolledStart,
  trendOf,
} from "./MetricChart.ts"
import type { History, ScrolledWindow } from "./MetricChart.ts"

const muted = (line: string): Row => [run(line, "muted")]

const withUnit = (view: MetricView, value: string) =>
  Option.match(view.unit, { onNone: () => value, onSome: (unit) => `${value} ${unit}` })

const fitted = (columns: number, text: (format: Format) => string) => wrappedWholeOr(inBothForms(text), columns)

const headlineIn = (view: MetricView, columns: number) =>
  wrappedWholeOr({ whole: view.headline, compact: view.compactHeadline }, columns)

const lifetime = (view: MetricView, prefix: string, columns: number) =>
  Option.match(view.observations, {
    onNone: () => [],
    onSome: ({ count, sum, min, max }) => [
      fitted(columns, (format) => `${prefix}count ${format(count)}`),
      fitted(columns, (format) => `sum ${withUnit(view, format(sum))}`),
      ...(count === 0
        ? []
        : [
            fitted(columns, (format) => `min ${withUnit(view, format(min))}`),
            fitted(columns, (format) => `max ${withUnit(view, format(max))}`),
          ]),
    ],
  })

const perSecond = (view: MetricView, rate: number, format: Format) => `${withUnit(view, format(rate))}/s`

const counterFigures = (view: MetricView, series: Option.Option<SeriesHistory>, columns: number) => {
  const rates = counterRates(
    Option.match(Option.filter(series, SeriesHistory.isAnyOf(["Counter"])), {
      onNone: () => [],
      onSome: (counter) => counter.samples,
    }),
  )

  return [
    `count ${headlineIn(view, columns)}`,
    ...rates.last.pipe(
      Option.map((rate) => fitted(columns, (format) => `${perSecond(view, rate.value, format)} last interval`)),
      Option.toArray,
    ),
    ...rates.overall.pipe(
      Option.map(({ perSecond: rate, over }) =>
        fitted(columns, (format) => `${perSecond(view, rate, format)} over ${spanText(over)}`),
      ),
      Option.toArray,
    ),
  ]
}

const gaugeFigures = (view: MetricView, series: Option.Option<SeriesHistory>, columns: number) => {
  const values = series.pipe(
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
        fitted(columns, (format) => `mean ${format(meanWithinRange(some))} of ${some.length} polls`),
      ],
    }),
  ]
}

const frequencyFigures = (view: MetricView, series: Option.Option<SeriesHistory>, columns: number) => [
  `${headlineIn(view, columns)} occurrences`,
  ...series.pipe(
    Option.filter(SeriesHistory.isAnyOf(["Frequency"])),
    Option.map((frequency) => `${frequency.occurrences.length} values`),
    Option.toArray,
  ),
  "since client start",
]

const figuresOf = (view: MetricView, series: Option.Option<SeriesHistory>, columns: number): ReadonlyArray<string> =>
  ({
    Counter: () => counterFigures(view, series, columns),
    Gauge: () => gaugeFigures(view, series, columns),
    Frequency: () => frequencyFigures(view, series, columns),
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
  ...Array.map(view.tags, (tag) => displayText(tagText(tag))),
  ...view.description.pipe(Option.map(displayText), Option.toArray),
]

const wrapped = (segments: ReadonlyArray<string>, columns: number, ink: "text" | "muted"): ReadonlyArray<Row> =>
  Array.map(wrapSegments(segments, columns), (line): Row => [run(line, ink)])

const wideHeader = (view: MetricView, series: Option.Option<SeriesHistory>, columns: number) => [
  ...wrapped(identitySegments(view, columns), columns, "text"),
  ...wrapped(labelSegments(view), columns, "muted"),
  ...wrapped(figuresOf(view, series, columns), columns, "text"),
]

const stackedHeader = (selected: Selected, columns: number): ReadonlyArray<Row> => [
  ...wrapped(
    [selected.view.type, ...Option.toArray(selected.view.unit), headlineIn(selected.view, columns)],
    columns,
    "text",
  ),
  ...(Distribution.$is("None")(selected.distribution)
    ? wrapped(figuresOf(selected.view, selected.series, columns), columns, "text")
    : []),
]

const captionFitting = (candidates: Array.NonEmptyReadonlyArray<string>, columns: number) =>
  Option.getOrElse(
    Array.findFirst(candidates, (candidate) => cellWidth(candidate) <= columns),
    () => Array.lastNonEmpty(candidates),
  )

const unitCaption = (view: MetricView, name: string) =>
  Option.match(view.unit, { onNone: () => name, onSome: (unit) => `${name} (${unit})` })

type DistributionPlan = {
  readonly caption: Row
  readonly body: ReadonlyArray<Row>
  readonly anchor: number
}

const heading = (text: string): Row => [run(text, "heading")]

const planOf = (view: MetricView, distribution: Distribution, columns: number): DistributionPlan =>
  Distribution.$match(distribution, {
    None: ({ text }) => ({ caption: heading("Distribution"), body: [muted(text)], anchor: 0 }),
    Waiting: ({ text }) => ({ caption: heading(unitCaption(view, "Distribution")), body: [muted(text)], anchor: 0 }),
    Bars: (bars) => ({
      caption: heading(captionFitting([`Distribution · ${bars.caption}`, unitCaption(view, "Distribution")], columns)),
      body: distributionLines(bars, columns, wrapSegments),
      anchor: bars.anchor,
    }),
  })

type Scrolled = {
  readonly pinned: ReadonlyArray<Row>
  readonly body: ReadonlyArray<Row>
  readonly anchor: number
  readonly rows: number
}

const windowOf = ({ pinned, body, anchor, rows }: Scrolled): ScrolledWindow => ({
  anchor,
  size: pinned.length + body.length <= rows ? body.length : Number.max(rows - pinned.length - 1, 1),
  total: body.length,
})

const hintText = (above: number, below: number) =>
  Array.join([...(above > 0 ? [`↑ ${above} above`] : []), ...(below > 0 ? [`↓ ${below} below`] : [])], " · ")

const scrolledRows = (scrolled: Scrolled, offset: number): ReadonlyArray<Row> => {
  const window = windowOf(scrolled)

  if (window.size >= window.total) {
    return [...scrolled.pinned, ...scrolled.body]
  }

  const start = scrolledStart({ ...window, offset })
  const below = window.total - start - window.size

  return [
    ...scrolled.pinned,
    ...Array.take(Array.drop(scrolled.body, start), window.size),
    muted(hintText(start, below)),
  ]
}

type Source = Option.Option<string>

export type FooterFacts = {
  readonly shown: number
  readonly points: number
  readonly kept: number
}

const footerSegments = (facts: FooterFacts, state: Freshness, context: MetricsFacts, source: Source) => [
  ...(facts.points > 0 ? [`newest ${facts.shown} of ${facts.points} points`] : []),
  `${facts.kept} polls kept`,
  ...Option.toArray(freshnessText(state)),
  ...source.pipe(
    Option.map((name) => `client ${displayText(name)}`),
    Option.toArray,
  ),
  intervalText(context.interval),
  ...lastPollText(context.lastPoll),
]

const rowCells = (row: Row) => Array.reduce(row, 0, (cells, part) => cells + cellWidth(part.text))

const longestFreshness = Freshness.Stalled({ sinceLastReply: Option.some(Duration.hours(99)) })

const historyCaption = (history: History, columns: number): Row => {
  const titled: Row = [run("History · ", "heading"), ...history.caption]

  return rowCells(titled) <= columns ? titled : history.caption
}

const withProvenance = (caption: Row, message: string, footer: ReadonlyArray<Row>, rows: number): ReadonlyArray<Row> =>
  2 + footer.length <= rows ? [caption, muted(message), ...footer] : [caption, ...footer]

const historyRows = (
  history: History,
  kept: number,
  context: MetricsFacts,
  source: Source,
  { columns, rows }: Viewport,
): ReadonlyArray<Row> => {
  const state = freshnessOf(context)
  const points = Array.reduce(history.lines, 0, (most, line) => Number.max(most, line.points.length))

  const footerFor = (shown: number, freshness: Freshness) =>
    wrapped(footerSegments({ shown, points, kept }, freshness, context, source), columns, "muted")

  const footerRows = footerFor(points, longestFreshness).length
  const plotRows = rows - 1 - footerRows

  const caption = historyCaption(history, columns)

  if (points === 0) {
    return withProvenance(caption, history.empty, footerFor(0, state), rows)
  }

  if (plotRows < fewestHistoryRows) {
    return withProvenance(caption, "History needs more rows.", footerFor(0, state), rows)
  }

  const plot = plotHistory(history, { columns, rows: plotRows }, context.lastPoll)

  const footer = footerFor(plot.mostDrawn, state)

  return [caption, ...plot.rows, ...footer, ...Array.makeBy(footerRows - footer.length, (): Row => [])]
}

export type ChartDetails = {
  readonly title: string
  readonly header: ReadonlyArray<Row>
  readonly distribution: ReadonlyArray<Row>
  readonly history: ReadonlyArray<Row>
}

const historyFloor = 1 + 4 + 2

const fewestDistributionRows = 1 + 3 + 1

type Selected = {
  readonly view: MetricView
  readonly series: Option.Option<SeriesHistory>
  readonly distribution: Distribution
  readonly history: Option.Option<History>
}

const selectedOf = (context: MetricsFacts): Option.Option<Selected> =>
  Option.map(selectedView(context), (view) => {
    const series = Record.get(context.history, view.key)

    return {
      view,
      series,
      distribution: Option.match(series, {
        onNone: () => Distribution.Waiting({ text: "Waiting for the first poll." }),
        onSome: (recorded) => distributionOf(view, recorded),
      }),
      history: Option.map(series, (recorded) => historyOf(view, recorded)),
    }
  })

type Budget = {
  readonly header: ReadonlyArray<Row>
  readonly blanks: boolean
  readonly scrolled: Scrolled
  readonly history: Viewport
}

const pinnedHeader = (header: ReadonlyArray<Row>, plan: DistributionPlan, area: Viewport): Budget => {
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

const headerScrolled = (header: ReadonlyArray<Row>, plan: DistributionPlan, rows: number): Scrolled => ({
  pinned: [],
  body: [...header, plan.caption, ...plan.body],
  anchor: 0,
  rows,
})

const scrolledHeader = (header: ReadonlyArray<Row>, plan: DistributionPlan, area: Viewport): Budget => {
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

const stackedBudget = (selected: Selected, left: Viewport, history: Viewport): Budget => {
  const header = stackedHeader(selected, left.columns)
  const plan = planOf(selected.view, selected.distribution, left.columns)
  const pinned = header.length + fewestShownOf(plan) <= left.rows

  return {
    header: pinned ? header : [],
    blanks: false,
    scrolled: pinned
      ? { pinned: [plan.caption], body: plan.body, anchor: plan.anchor, rows: left.rows - header.length }
      : headerScrolled(header, plan, left.rows),
    history,
  }
}

const budgetOf = (selected: Selected, layout: ChartsSplit): Budget =>
  ChartsSplit.$match(layout, {
    Beside: ({ roomy, details }) => besideBudget(selected, inside(details, roomy)),
    Stacked: ({ distribution, history }) =>
      stackedBudget(selected, inside(distribution, false), inside(history, false)),
  })

export const chartDetailsWindow = (context: MetricsFacts): Option.Option<ScrolledWindow> =>
  Option.map(selectedOf(context), (selected) => windowOf(budgetOf(selected, chartsSplitOf(context)).scrolled))

const sourceOf = (context: MetricsFacts, layout: ChartsSplit): Source =>
  ChartsSplit.$match(layout, {
    Beside: () => Option.none(),
    Stacked: () => Option.map(polledClient(context), (client) => client.name),
  })

const chartDetails = (
  context: MetricsFacts,
  layout: ChartsSplit,
  selected: Selected,
  detailsOffset: number,
): ChartDetails => {
  const budget = budgetOf(selected, layout)
  const kept = Option.match(selected.series, { onNone: () => 0, onSome: keptPolls })
  const blank: ReadonlyArray<Row> = budget.blanks ? [[]] : []
  const source = sourceOf(context, layout)

  return {
    title: ChartsSplit.$match(layout, {
      Beside: () => `${displayText(selected.view.id)} · ${selected.view.type}`,
      Stacked: () => displayText(selected.view.id),
    }),
    header: [...budget.header, ...blank],
    distribution: [...scrolledRows(budget.scrolled, detailsOffset), ...blank],
    history: Option.match(selected.history, {
      onNone: () =>
        withProvenance(
          [run("History", "heading")],
          "Waiting for the first poll.",
          wrapped(
            footerSegments({ shown: 0, points: 0, kept: 0 }, freshnessOf(context), context, source),
            budget.history.columns,
            "muted",
          ),
          budget.history.rows,
        ),
      onSome: (history) => historyRows(history, kept, context, source, budget.history),
    }),
  }
}

export type ChartsPane = {
  readonly layout: ChartsSplit
  readonly summary: PollingSummary
  readonly list: ReadonlyArray<{ readonly key: string; readonly row: Row }>
  readonly cursor: number
  readonly window: RowWindow
  readonly details: Option.Option<ChartDetails>
}

const listColumns = ChartsSplit.$match({
  Beside: ({ roomy, list }) => inside(list, roomy).columns,
  Stacked: ({ list }) => inside(list, false).columns,
})

export type ChartsView = {
  readonly chartsScroll: number
  readonly details: number
}

export const chartsPane: {
  (view: ChartsView): (context: MetricsFacts) => ChartsPane
  (context: MetricsFacts, view: ChartsView): ChartsPane
} = Function.dual(2, (context: MetricsFacts, view: ChartsView): ChartsPane => {
  const layout = chartsSplitOf(context)
  const columns = listLayout(listColumns(layout))
  const shown = Array.take(Array.drop(context.views, view.chartsScroll), chartListRows(layout))
  const selected = selectedIndex(context)
  const names = sharedIdNames(context.views, shown, () => columns.nameWidth)

  const trendOfView = (metric: MetricView) =>
    Option.match(Record.get(context.history, metric.key), { onNone: () => [], onSome: trendOf })

  return {
    layout,
    summary: pollingSummary(context),
    list: Array.map(shown, (metric) => ({
      key: metric.key,
      row: listRow(metric, trendOfView(metric), columns, Option.map(Record.get(names, metric.key), rowText)),
    })),
    cursor: selected - view.chartsScroll,
    window: {
      first: view.chartsScroll,
      shown: shown.length,
      total: context.views.length,
      selected: Array.isReadonlyArrayEmpty(context.views) ? Option.none() : Option.some(selected),
    },
    details: Option.map(selectedOf(context), (chosen) => chartDetails(context, layout, chosen, view.details)),
  }
})
