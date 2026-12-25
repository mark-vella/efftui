import * as Array from "effect/Array"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as Component from "effect/ui/Component"
import * as Subscription from "effect/ui/Subscription"
import * as UiSchema from "effect/ui/UiSchema"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import { Viewport } from "@efftui/app/scroll.ts"
import { Pane } from "@efftui/app/state.ts"
import { CommandRequest } from "@efftui/commands/CommandRequests.ts"
import { RequestCommand, requestCommandLayer } from "@efftui/commands/RequestCommand.ts"
import { onCommands } from "@efftui/keymap/KeyCommands.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import type { HexColor, Theme } from "@efftui/theme/palette.ts"
import { storeTrees } from "@efftui/tracer/SpanStore.ts"
import { SpanTreeSchema } from "@efftui/tracer/SpanTree.ts"
import * as Shared from "@efftui/ui/shared.ts"
import { shownLayout, splitPane } from "@efftui/ui/split-pane.ts"
import { safeText, textLine } from "@efftui/ui/text.ts"

import type { Ink } from "./HeatmapChart.ts"
import { heatmapPane } from "./pane.ts"
import type { HeatmapPane as HeatmapPaneView } from "./pane.ts"
import * as State from "./state.ts"

type Message = typeof HeatmapMessage.Type

export const HeatmapMessage = UiSchema.TaggedEnum({
  ChangedTree: { tree: SpanTreeSchema },
  ResizedBody: { body: Viewport },
  MovedCursor: { columns: Schema.Int, bands: Schema.Int },
  WentToBusiest: {},
  PressedNextFilter: {},
  PressedPreviousFilter: {},
  ScrolledDetails: { by: Schema.Int },
  PressedCopy: {},
  PressedReveal: {},
})

const treeChanges = Subscription.make(
  "SpanStore.trees",
  storeTrees().pipe(Stream.map((tree) => HeatmapMessage.ChangedTree({ tree }))),
)

type H = OpenTui.H<Message>

const inks = (theme: Theme): Record<Ink, HexColor> => ({
  label: theme.textMuted,
  accent: theme.accent,
  axis: theme.border,
  density: theme.primary,
  row: theme.background,
})

const chartRow = (h: H, theme: Theme, row: HeatmapPaneView["chart"][number]) => {
  const colors = inks(theme)
  const drawn = Array.filter(row.value, (segment) => segment.text.length > 0)

  return h.box
    .key(`${row.line}`)
    .style({ height: 1, flexShrink: 0 })
    .children(
      safeText(
        h,
        { wrapMode: "none", truncate: true },
        ...Array.map(drawn, (segment) => ({ text: segment.text, fg: colors[segment.fg], bg: colors[segment.bg] })),
      ),
    )
}

const noSpans = (h: H, theme: Theme) =>
  h.box
    .style({ flexDirection: "column", flexShrink: 0 })
    .children(
      safeText(h, { fg: theme.text }, "No ended spans yet."),
      safeText(h, { fg: theme.textMuted }, "Each span lands in a cell here by when it ended and how long it took."),
    )

const footer = (h: H, theme: Theme, [cell, names]: readonly [string, string]) => [
  h.box.style({ flexGrow: 1 }),
  textLine(h, { fg: theme.text }, cell),
  textLine(h, { fg: theme.textMuted }, names),
]

export const HeatmapPane = OpenTui.component({
  name: "HeatmapPane",
  props: Schema.Struct({ focus: Pane, active: Schema.Boolean }),
  model: State.HeatmapState,
  message: HeatmapMessage,
  reads: { theme: Shared.Palette, keys: Shared.CommandKeys, terminal: Shared.TerminalSize },
})
  .make({
    init: () => State.initialState,
    subscriptions: (pane) => [
      ...(pane.props.active ? [treeChanges] : []),
      onCommands<Message>({
        [CommandMap.heatmap_left]: HeatmapMessage.MovedCursor({ columns: -1, bands: 0 }),
        [CommandMap.heatmap_right]: HeatmapMessage.MovedCursor({ columns: 1, bands: 0 }),
        [CommandMap.heatmap_up]: HeatmapMessage.MovedCursor({ columns: 0, bands: 1 }),
        [CommandMap.heatmap_down]: HeatmapMessage.MovedCursor({ columns: 0, bands: -1 }),
        [CommandMap.heatmap_busiest]: HeatmapMessage.WentToBusiest(),
        [CommandMap.heatmap_filter]: HeatmapMessage.PressedNextFilter(),
        [CommandMap.heatmap_filter_back]: HeatmapMessage.PressedPreviousFilter(),
        ...(pane.props.active && {
          [CommandMap.details_down]: HeatmapMessage.ScrolledDetails({ by: 1 }),
          [CommandMap.details_up]: HeatmapMessage.ScrolledDetails({ by: -1 }),
          [CommandMap.value_copy]: HeatmapMessage.PressedCopy(),
          [CommandMap.location_reveal]: HeatmapMessage.PressedReveal(),
        }),
      }),
    ],
    update: ($, message) => {
      const { model } = $

      const request = (requested: CommandRequest) => $.run(RequestCommand.make({ request: requested }))

      return HeatmapMessage.match(message, {
        ChangedTree: (change) => State.treeChanged(model, change.tree),
        ResizedBody: (resize) => State.bodyResized(model, resize.body),
        MovedCursor: (move) => State.cursorMoved(model, { columns: move.columns, bands: move.bands }),
        WentToBusiest: () => State.wentToBusiest(model),
        PressedNextFilter: () => State.filteredByNext(model),
        PressedPreviousFilter: () => State.filteredByPrevious(model),
        ScrolledDetails: (scroll) => State.detailsScrolled(model, scroll.by),
        PressedCopy: () => request(CommandRequest.cases.Copy.make({ selected: State.heatmapSelected(model) })),
        PressedReveal: () => request(CommandRequest.cases.Reveal.make({ selected: State.heatmapSelected(model) })),
      })
    },
    view: (h, model) => {
      const { theme, keys, terminal } = h.reads
      const pane = heatmapPane(model)

      return splitPane(
        h,
        {
          theme,
          keys,
          title: "Heatmap · duration over time",
          layout: shownLayout(pane.layout, "cell", terminal),
          focus: h.props.focus,
          onResize: (body) => HeatmapMessage.ResizedBody({ body }),
          details: pane.details,
          detailsTop: pane.detailsTop,
          detailsCursor: Option.none(),
        },
        textLine(h, { fg: theme.textMuted }, `${pane.scope} · rows are duration bands (lower, upper]`),
        pane.layout.roomy && h.box.style({ height: 1, flexShrink: 0 }),
        pane.chart.length === 0 ? noSpans(h, theme) : Array.map(pane.chart, (row) => chartRow(h, theme, row)),
        pane.layout.roomy && pane.footer.length === 2 && footer(h, theme, pane.footer),
      )
    },
  })
  .pipe(Component.provide([requestCommandLayer]))
