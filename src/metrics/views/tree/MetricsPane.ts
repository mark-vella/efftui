import * as Array from "effect/Array"
import type * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as UiSchema from "effect/ui/UiSchema"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import { Viewport } from "@efftui/app/scroll.ts"
import { Pane } from "@efftui/app/state.ts"
import { CommandRequest } from "@efftui/commands/CommandRequests.ts"
import type { Selected } from "@efftui/commands/selection.ts"
import { onCommands } from "@efftui/keymap/KeyCommands.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import { MetricsFacts } from "@efftui/metrics/facts.ts"
import * as Parts from "@efftui/metrics/parts.ts"
import { TreeRow } from "@efftui/metrics/tree.ts"
import { inside } from "@efftui/ui/layout-budget.ts"
import { overflowHint } from "@efftui/ui/overflow.ts"
import * as Shared from "@efftui/ui/shared.ts"
import { shownLayout, splitPane } from "@efftui/ui/split-pane.ts"
import { textLine } from "@efftui/ui/text.ts"

import { metricsTreePane, treeLine } from "./pane.ts"
import * as State from "./state.ts"

type Message = typeof MetricsPaneMessage.Type

export const MetricsPaneMessage = UiSchema.TaggedEnum({
  ChangedFacts: { before: MetricsFacts },
  ScrolledDetails: { by: Schema.Int },
  PressedCopy: {},
  PressedReveal: {},
  ResizedBody: { body: Viewport },
})

export const MetricsPaneEvents = UiSchema.TaggedEnum({
  Requested: { request: CommandRequest },
  Resized: { body: Viewport },
})

const rowKey = TreeRow.$match({
  Metric: (metric) => metric.view.key,
  Detail: (row) => `${row.key}/${row.detail.label}/${row.ordinal}`,
})

export const MetricsPane = OpenTui.component({
  name: "MetricsPane",
  props: Schema.Struct({
    ...MetricsFacts.fields,
    focus: Pane,
    active: Schema.Boolean,
    copies: Schema.Literals(["row", "detail"]),
  }),
  model: State.TreeState,
  message: MetricsPaneMessage,
  events: MetricsPaneEvents,
  reads: { theme: Shared.Palette, keys: Shared.CommandKeys, terminal: Shared.TerminalSize },
}).make({
  init: () => State.initialState,
  onPropsChange: (_props, previous) => MetricsPaneMessage.ChangedFacts({ before: previous }),
  subscriptions: (pane) => [
    pane.props.active &&
      onCommands<Message>({
        [CommandMap.details_down]: MetricsPaneMessage.ScrolledDetails({ by: 1 }),
        [CommandMap.details_up]: MetricsPaneMessage.ScrolledDetails({ by: -1 }),
        [CommandMap.value_copy]: MetricsPaneMessage.PressedCopy(),
        [CommandMap.location_reveal]: MetricsPaneMessage.PressedReveal(),
      }),
  ],
  update: ($, message) => {
    const { model, props } = $

    const copy = (maybeSelected: Option.Option<Selected>) =>
      $.emit(MetricsPaneEvents.Requested({ request: CommandRequest.cases.Copy.make({ selected: maybeSelected }) }))

    return MetricsPaneMessage.match(message, {
      ChangedFacts: (change) => $.evolve(State.factsChanged(model, { before: change.before, after: props })),
      ScrolledDetails: (scroll) => $.evolve(State.detailsMoved(model, props, scroll.by)),
      PressedCopy: () => copy(props.copies === "row" ? State.rowSelected(props) : State.detailSelected(model, props)),
      PressedReveal: () =>
        $.emit(
          MetricsPaneEvents.Requested({
            request: CommandRequest.cases.Reveal.make({ selected: State.rowSelected(props) }),
          }),
        ),
      ResizedBody: (resize) => $.emit(MetricsPaneEvents.Resized({ body: resize.body })),
    })
  },
  view: (h, model) => {
    const { theme, keys, terminal } = h.reads
    const pane = metricsTreePane(h.props, model)
    const { columns } = inside(pane.layout.main, pane.layout.roomy)

    return splitPane(
      h,
      {
        theme,
        keys,
        title: "Metrics · Tree",
        layout: shownLayout(pane.layout, "row", terminal),
        focus: h.props.focus,
        onResize: (body) => MetricsPaneMessage.ResizedBody({ body }),
        details: pane.details,
        detailsTop: pane.detailsTop,
        detailsCursor: pane.detailsCursor,
      },
      Parts.metricsSummary({ h, theme, keys, summary: pane.summary, columns }),
      pane.layout.roomy && h.box.style({ height: 1, flexShrink: 0 }),
      ...(pane.window.total === 0
        ? [
            Parts.noMetrics({
              h,
              theme,
              status: pane.summary.status,
              note: "Each series gets a row here, with its latest value.",
            }),
          ]
        : [
            ...Array.map(pane.rows, (row, index) =>
              Parts.runsLine({
                h,
                theme,
                row: treeLine(row, columns, pane.names),
                selected: index === pane.cursor,
              }).key(rowKey(row)),
            ),
            h.box.style({ flexGrow: 1 }),
            textLine(h, { fg: theme.textMuted }, overflowHint(pane.window)),
          ]),
    )
  },
})
