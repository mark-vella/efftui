import * as Array from "effect/Array"
import type * as Data from "effect/Data"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Mount from "effect/ui/Mount"
import * as UiSchema from "effect/ui/UiSchema"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import { Pane } from "@efftui/app/machine.ts"
import { Viewport } from "@efftui/app/scroll.ts"
import { CommandRequest } from "@efftui/commands/CommandRequests.ts"
import { onCommands } from "@efftui/keymap/KeyCommands.ts"
import type { CommandKeys } from "@efftui/keymap/command-keys.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import { run } from "@efftui/metrics/Run.ts"
import type { Row } from "@efftui/metrics/Run.ts"
import { MetricsFacts } from "@efftui/metrics/facts.ts"
import * as Parts from "@efftui/metrics/parts.ts"
import type { Theme } from "@efftui/theme/palette.ts"
import { cellWidth } from "@efftui/ui/display-text.ts"
import { paneFrame } from "@efftui/ui/frame.ts"
import * as LayoutBudget from "@efftui/ui/layout-budget.ts"
import { Measure } from "@efftui/ui/measured.ts"
import { numberLines } from "@efftui/ui/numbered-lines.ts"
import { overflowHint } from "@efftui/ui/overflow.ts"
import * as Shared from "@efftui/ui/shared.ts"
import { safeText, textLine } from "@efftui/ui/text.ts"

import { chartsPane } from "./pane.ts"
import type { ChartsPane as ChartsPaneView } from "./pane.ts"
import * as State from "./state.ts"

type Message = typeof ChartsPaneMessage.Type

export const ChartsPaneMessage = UiSchema.TaggedEnum({
  ChangedFacts: { before: MetricsFacts },
  ScrolledDetails: { by: Schema.Int },
  PressedCopy: {},
  PressedReveal: {},
  ResizedBody: { body: Viewport },
})

export const ChartsPaneEvents = UiSchema.TaggedEnum({
  Requested: { request: CommandRequest },
  Resized: { body: Viewport },
})

const statusRows = 1

/** The room the pane gets once it is measured. */
const terminalBody = (terminal: Viewport): Viewport => ({
  columns: terminal.columns,
  rows: Number.max(terminal.rows - LayoutBudget.headerRows - statusRows, 0),
})

type H = OpenTui.H<Message>

type Drawn = {
  readonly theme: Theme
  readonly keys: CommandKeys
  readonly pane: ChartsPaneView
  readonly focus: Pane
}

const legends = [
  "C counter · G gauge · H histogram · S summary · F frequency",
  "C counter G gauge H histogram S summary F frequency",
  "C count · G gauge · H hist · S summary · F freq",
] as const

const legendFor = (columns: number) =>
  Option.getOrElse(
    Array.findFirst(legends, (legend) => cellWidth(legend) <= columns),
    () => legends[2],
  )

const lines = (h: H, theme: Theme, rows: ReadonlyArray<Row>) =>
  Array.map(numberLines(rows), (numbered) =>
    Parts.runsLine({ h, theme, row: numbered.value, selected: false }).key(`${numbered.line}`),
  )

const listRows = (h: H, drawn: Drawn) => {
  const { theme, pane } = drawn

  return pane.window.total === 0
    ? [
        Parts.noMetrics({
          h,
          theme,
          status: pane.summary.status,
          note: "Each metric gets a sparkline here, and the selected one its charts.",
        }),
      ]
    : Array.map(pane.list, (listed, index) =>
        Parts.runsLine({ h, theme, row: listed.row, selected: index === pane.cursor }).key(listed.key),
      )
}

const beside = (h: H, drawn: Drawn, layout: Data.TaggedEnum.Value<LayoutBudget.ChartsSplit, "Beside">) => {
  const { theme, pane, focus } = drawn
  const padding = layout.roomy ? 1 : 0
  const { columns } = LayoutBudget.inside(layout.list, layout.roomy)

  return [
    h.box
      .key("list")
      .style({
        width: layout.list.columns,
        height: layout.list.rows,
        flexShrink: 0,
        flexDirection: "column",
        paddingX: padding,
        overflow: "hidden",
        ...paneFrame(theme, "Metrics · sparkline per series", focus === "main"),
      })
      .children(
        Parts.metricsSummary({ h, theme, keys: drawn.keys, summary: pane.summary, columns }),
        layout.roomy && h.box.style({ height: 1, flexShrink: 0 }),
        listRows(h, drawn),
        h.box.style({ flexGrow: 1 }),
        pane.window.total > 0 && [
          textLine(h, { fg: theme.textMuted }, legendFor(columns)),
          textLine(h, { fg: theme.textMuted }, overflowHint(pane.window)),
        ],
      ),
    h.box
      .key("details")
      .style({
        width: layout.details.columns,
        height: layout.details.rows,
        flexShrink: 0,
        flexDirection: "column",
        paddingX: padding,
        overflow: "hidden",
        ...paneFrame(
          theme,
          Option.match(pane.details, { onNone: () => "Selected metric", onSome: (details) => details.title }),
          focus === "details",
        ),
      })
      .children(
        Option.match(pane.details, {
          onNone: () => [safeText(h, { fg: theme.textMuted }, "No metric selected.")],
          onSome: (details) => lines(h, theme, [...details.header, ...details.distribution, ...details.history]),
        }),
      ),
  ]
}

const stacked = (h: H, drawn: Drawn, layout: Data.TaggedEnum.Value<LayoutBudget.ChartsSplit, "Stacked">) => {
  const { theme, pane, focus } = drawn

  const panel = (title: string, width: number, rows: ReadonlyArray<Row>) =>
    h.box
      .style({
        width,
        height: layout.distribution.rows,
        flexShrink: 0,
        flexDirection: "column",
        overflow: "hidden",
        ...paneFrame(theme, title, focus === "details"),
      })
      .children(lines(h, theme, rows))

  const details = Option.getOrElse(pane.details, () => ({
    title: "Selected metric",
    header: [[run("No metric selected.", "muted")]],
    distribution: [],
    history: [],
  }))

  return [
    h.box
      .key("list")
      .style({
        width: layout.list.columns,
        height: layout.list.rows,
        flexShrink: 0,
        flexDirection: "column",
        overflow: "hidden",
        ...paneFrame(
          theme,
          pane.window.total === 0 ? "Metrics" : `Metrics · ${overflowHint(pane.window)}`,
          focus === "main",
        ),
      })
      .children(
        pane.window.total === 0 &&
          Parts.metricsSummary({
            h,
            theme,
            keys: drawn.keys,
            summary: pane.summary,
            columns: LayoutBudget.inside(layout.list, false).columns,
          }),
        listRows(h, drawn),
      ),
    h.box
      .key("panels")
      .style({ flexDirection: "row", flexShrink: 0 })
      .children(
        panel(details.title, layout.distribution.columns, [...details.header, ...details.distribution]),
        panel("History", layout.history.columns, details.history),
      ),
  ]
}

export const ChartsPane = OpenTui.component({
  name: "ChartsPane",
  props: Schema.Struct({ ...MetricsFacts.fields, focus: Pane, active: Schema.Boolean }),
  model: State.ChartsState,
  message: ChartsPaneMessage,
  events: ChartsPaneEvents,
  reads: { theme: Shared.Palette, keys: Shared.CommandKeys, terminal: Shared.TerminalSize },
}).make({
  init: () => State.initialState,
  onPropsChange: (_props, previous) => ChartsPaneMessage.ChangedFacts({ before: previous }),
  subscriptions: (pane) => [
    pane.props.active &&
      onCommands<Message>({
        [CommandMap.details_down]: ChartsPaneMessage.ScrolledDetails({ by: 1 }),
        [CommandMap.details_up]: ChartsPaneMessage.ScrolledDetails({ by: -1 }),
        [CommandMap.value_copy]: ChartsPaneMessage.PressedCopy(),
        [CommandMap.location_reveal]: ChartsPaneMessage.PressedReveal(),
      }),
  ],
  update: ($, message) => {
    const { model, props } = $
    const request = (requested: CommandRequest) => $.emit(ChartsPaneEvents.Requested({ request: requested }))

    return ChartsPaneMessage.match(message, {
      ChangedFacts: (change) => $.evolve(State.factsChanged(model, { before: change.before, after: props })),
      ScrolledDetails: (scroll) => $.evolve(State.detailsScrolled(model, props, scroll.by)),
      PressedCopy: () => request(CommandRequest.cases.Copy.make({ selected: State.metricSelected(props) })),
      PressedReveal: () => request(CommandRequest.cases.Reveal.make({ selected: State.metricSelected(props) })),
      ResizedBody: (resize) => $.emit(ChartsPaneEvents.Resized({ body: resize.body })),
    })
  },
  view: (h, model) => {
    const { theme, keys, terminal } = h.reads
    const pane = chartsPane(h.props, model)

    const layout = LayoutBudget.isMeasured(pane.layout.list)
      ? pane.layout
      : LayoutBudget.chartsSplit(terminalBody(terminal))

    const drawn = { theme, keys, pane, focus: h.props.focus }

    return h.box
      .style({
        flexGrow: 1,
        flexDirection: LayoutBudget.ChartsSplit.$is("Beside")(layout) ? "row" : "column",
        overflow: "hidden",
      })
      .onMount(Measure().pipe(Mount.map((body) => ChartsPaneMessage.ResizedBody({ body }))))
      .children(
        LayoutBudget.ChartsSplit.$match(layout, {
          Beside: (split) => beside(h, drawn, split),
          Stacked: (split) => stacked(h, drawn, split),
        }),
      )
  },
})
