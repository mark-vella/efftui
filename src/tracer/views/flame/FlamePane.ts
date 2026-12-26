import * as Array from "effect/Array"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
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
import type { CommandKeys } from "@efftui/keymap/command-keys.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import type { Theme } from "@efftui/theme/palette.ts"
import { spanClock, storeTrees } from "@efftui/tracer/SpanStore.ts"
import { SpanTreeSchema } from "@efftui/tracer/SpanTree.ts"
import { cellWidth } from "@efftui/ui/display-text.ts"
import type { FlameRows } from "@efftui/ui/layout-budget.ts"
import * as Shared from "@efftui/ui/shared.ts"
import { shownLayout, splitPane } from "@efftui/ui/split-pane.ts"
import { safeText, textLine } from "@efftui/ui/text.ts"

import type { FlameRun } from "./FlameLayout.ts"
import { flameInks } from "./inks.ts"
import { flamePane } from "./pane.ts"
import type { FlamePane as FlamePaneView, FlameRow } from "./pane.ts"
import * as State from "./state.ts"

type Message = typeof FlameMessage.Type

export const FlameMessage = UiSchema.TaggedEnum({
  ChangedTree: { tree: SpanTreeSchema, now: Schema.BigInt },
  TickedClock: { now: Schema.BigInt },
  ShowedPane: {},
  ResizedBody: { body: Viewport },
  MovedToChild: {},
  MovedToParent: {},
  MovedToPrevious: {},
  MovedToNext: {},
  ZoomedIn: {},
  ResetZoom: {},
  ToggledScope: {},
  ScrolledDetails: { by: Schema.Int },
  PressedCopy: {},
  PressedReveal: {},
})

const treeChanges = Subscription.make(
  "SpanStore.trees",
  storeTrees().pipe(
    Stream.mapEffect((tree) => Effect.map(Clock.currentTimeNanos, (now) => FlameMessage.ChangedTree({ tree, now }))),
  ),
)

const clockTicks = Subscription.make(
  "spanClock",
  spanClock.pipe(Stream.map((now) => FlameMessage.TickedClock({ now }))),
)

type H = OpenTui.H<Message>

const runLine = (h: H, theme: Theme, runs: ReadonlyArray<FlameRun>) => {
  const inks = flameInks(theme)
  const drawn = Array.filter(runs, (run) => run.text.length > 0)

  return h.box.style({ height: 1, flexShrink: 0 }).children(
    safeText(
      h,
      { wrapMode: "none", truncate: true },
      ...Array.map(drawn, (run) => {
        const { fg, bg, mark, attributes } = inks[run.fill]

        return { text: run.text, fg: run.ink === "error" ? mark : fg, bg, attributes }
      }),
    ),
  )
}

const blankRuns = (runs: ReadonlyArray<FlameRun>): ReadonlyArray<FlameRun> =>
  Array.map(runs, (run) => ({ ...run, text: " ".repeat(cellWidth(run.text)) }))

const boxesRow = (h: H, theme: Theme, row: FlameRow & Pick<FlameRows, "blockRows">) =>
  h.box
    .key(`${row.depth}`)
    .style({ height: row.blockRows, flexShrink: 0, flexDirection: "column" })
    .children(runLine(h, theme, row.runs), row.blockRows === 2 && runLine(h, theme, blankRuns(row.runs)))

const noSpans = (h: H, theme: Theme) =>
  h.box
    .style({ flexDirection: "column", flexShrink: 0 })
    .children(
      safeText(h, { fg: theme.text }, "No spans yet."),
      safeText(h, { fg: theme.textMuted }, "Spans merge here by their path of names, the longest first."),
    )

const footer = (h: H, theme: Theme, shown: { readonly pane: FlamePaneView; readonly keys: CommandKeys }) => {
  const { pane } = shown

  const hint = Option.fromUndefinedOr(shown.keys[CommandMap.flame_zoom]).pipe(
    Option.filter(() => pane.layout.roomy),
    Option.match({
      onNone: () => [],
      onSome: (keys) => [" · ", { text: keys, fg: theme.accent }, " zooms the selected box"],
    }),
  )

  return textLine(h, { fg: theme.textMuted }, `${pane.depth} · red tint or ▌ = some failed · + not ended`, ...hint)
}

const blankRow = (h: H) => h.box.style({ height: 1, flexShrink: 0 })

const flameGraph = (h: H, theme: Theme, shown: { readonly pane: FlamePaneView; readonly keys: CommandKeys }) => {
  const { rows, summary } = shown.pane
  const { graph } = shown.pane

  return [
    graph.summary && textLine(h, { fg: theme.textMuted }, summary),
    graph.blanks && blankRow(h),
    ...Array.map(rows, (row) => boxesRow(h, theme, { ...row, blockRows: graph.blockRows })),
    h.box.style({ flexGrow: 1 }),
    graph.blanks && blankRow(h),
    footer(h, theme, shown),
  ]
}

export const FlamePane = OpenTui.component({
  name: "FlamePane",
  props: Schema.Struct({
    focus: Pane,
    active: Schema.Boolean,
    /** The root of the trace the Waterfall shows, which `t` narrows to. */
    waterfallTrace: Schema.String.pipe(Schema.Option),
  }),
  model: State.FlameState,
  message: FlameMessage,
  reads: { theme: Shared.Palette, keys: Shared.CommandKeys, terminal: Shared.TerminalSize },
})
  .make({
    init: () => State.initialState,
    onPropsChange: (props, previous) => (props.active && !previous.active ? FlameMessage.ShowedPane() : undefined),
    subscriptions: (pane) => [
      treeChanges,
      ...(pane.props.active && State.isLive(pane.model) ? [clockTicks] : []),
      onCommands<Message>({
        [CommandMap.flame_child]: FlameMessage.MovedToChild(),
        [CommandMap.flame_parent]: FlameMessage.MovedToParent(),
        [CommandMap.flame_previous]: FlameMessage.MovedToPrevious(),
        [CommandMap.flame_next]: FlameMessage.MovedToNext(),
        [CommandMap.flame_zoom]: FlameMessage.ZoomedIn(),
        [CommandMap.flame_reset]: FlameMessage.ResetZoom(),
        [CommandMap.flame_scope]: FlameMessage.ToggledScope(),
        ...(pane.props.active && {
          [CommandMap.details_down]: FlameMessage.ScrolledDetails({ by: 1 }),
          [CommandMap.details_up]: FlameMessage.ScrolledDetails({ by: -1 }),
          [CommandMap.value_copy]: FlameMessage.PressedCopy(),
          [CommandMap.location_reveal]: FlameMessage.PressedReveal(),
        }),
      }),
    ],
    update: ($, message) => {
      const { model, props } = $

      const request = (requested: CommandRequest) => $.run(RequestCommand.make({ request: requested }))

      return FlameMessage.match(message, {
        ChangedTree: (change) =>
          props.active
            ? State.treeChanged(model, change.tree, change.now)
            : State.treeChangedWhileHidden(model, change.tree, change.now),
        TickedClock: (tick) => State.clockTicked(model, tick.now),
        ShowedPane: () => State.shown(model),
        ResizedBody: (resize) => State.bodyResized(model, resize.body),
        MovedToChild: () => State.movedToChild(model),
        MovedToParent: () => State.movedToParent(model),
        MovedToPrevious: () => State.movedToPrevious(model),
        MovedToNext: () => State.movedToNext(model),
        ZoomedIn: () => State.zoomedIn(model),
        ResetZoom: () => State.zoomReset(model),
        ToggledScope: () => State.scopeToggled(model, props.waterfallTrace),
        ScrolledDetails: (scroll) => State.detailsScrolled(model, scroll.by),
        PressedCopy: () => request(CommandRequest.cases.Copy.make({ selected: State.flameSelected(model) })),
        PressedReveal: () => request(CommandRequest.cases.Reveal.make({ selected: State.flameSelected(model) })),
      })
    },
    view: (h, model) => {
      const { theme, keys, terminal } = h.reads
      const pane = flamePane(model)

      return splitPane(
        h,
        {
          theme,
          keys,
          title: pane.title,
          layout: shownLayout(pane.layout, "flame", terminal),
          focus: h.props.focus,
          onResize: (body) => FlameMessage.ResizedBody({ body }),
          details: pane.details,
          detailsTop: pane.detailsTop,
          detailsCursor: Option.none(),
        },
        pane.storeIsEmpty ? noSpans(h, theme) : flameGraph(h, theme, { pane, keys }),
      )
    },
  })
  .pipe(Component.provide([requestCommandLayer]))
