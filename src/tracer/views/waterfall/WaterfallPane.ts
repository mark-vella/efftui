import * as Array from "effect/Array"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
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
import type { HexColor, Theme } from "@efftui/theme/palette.ts"
import { spanClock, storeTrees } from "@efftui/tracer/SpanStore.ts"
import { SpanTreeSchema } from "@efftui/tracer/SpanTree.ts"
import type { Ink } from "@efftui/tracer/bars.ts"
import * as SpanText from "@efftui/tracer/span-text.ts"
import { padEndToCells } from "@efftui/ui/display-text.ts"
import { lazyElement } from "@efftui/ui/lazy-element.ts"
import { overflowHint } from "@efftui/ui/overflow.ts"
import * as Shared from "@efftui/ui/shared.ts"
import { shownLayout, splitPane } from "@efftui/ui/split-pane.ts"
import { safeText, textLine } from "@efftui/ui/text.ts"

import * as TimelineLayout from "./TimelineLayout.ts"
import * as TimelinePane from "./pane.ts"
import * as State from "./state.ts"

type Message = typeof WaterfallMessage.Type

export const WaterfallMessage = UiSchema.TaggedEnum({
  ChangedTree: { tree: SpanTreeSchema, now: Schema.BigInt },
  TickedClock: { now: Schema.BigInt },
  ShowedPane: {},
  ResizedBody: { body: Viewport },
  MovedCursor: { by: Schema.Int },
  WentToNewest: {},
  ExpandedRow: {},
  CollapsedRow: {},
  ZoomedIn: {},
  ZoomedOut: {},
  PannedEarlier: {},
  PannedLater: {},
  FittedWindow: {},
  ToggledFollowing: {},
  ToggledScope: {},
  MovedDetails: { by: Schema.Int },
  PressedCopy: {},
  PressedReveal: {},
})

export const WaterfallEvents = UiSchema.TaggedEnum({
  SelectedTrace: { rootId: Schema.String.pipe(Schema.Option) },
})

const treeChanges = Subscription.make(
  "SpanStore.trees",
  storeTrees(TimelineLayout.layOutAhead).pipe(
    Stream.mapEffect((tree) =>
      Effect.map(Clock.currentTimeNanos, (now) => WaterfallMessage.ChangedTree({ tree, now })),
    ),
  ),
)

const clockTicks = Subscription.make(
  "spanClock",
  spanClock.pipe(Stream.map((now) => WaterfallMessage.TickedClock({ now }))),
)

type H = OpenTui.H<Message>

const spanRow = (
  h: H,
  entry: TimelineLayout.RowEntry,
  framing: State.Framing,
  columns: TimelinePane.Columns,
  now: bigint,
  isSelected: boolean,
  theme: Theme,
) => {
  const row = TimelinePane.paneRow(entry, { framing, columns, now })
  const colors = SpanText.outcomeColors(theme)
  const background = isSelected ? theme.selection : theme.background
  const inks: Record<Ink, HexColor> = { bar: colors[row.tone], row: background }
  const cell = { flexShrink: 0, wrapMode: "none" } as const
  const drawn = Array.filter(row.runs, (run) => run.text.length > 0)

  return h.box
    .key(row.spanId)
    .style({ height: 1, flexShrink: 0, flexDirection: "row", backgroundColor: background })
    .children(
      safeText(h, { ...cell, width: columns.name, truncate: true, fg: theme.text }, row.name),
      safeText(h, { ...cell, width: TimelinePane.durationCells, truncate: true, fg: theme.text }, row.duration),
      safeText(
        h,
        { ...cell, width: TimelinePane.outcomeCells, fg: colors[row.outcome] },
        SpanText.outcomeText[row.outcome],
      ),
      safeText(h, cell, ...Array.map(drawn, (run) => ({ text: run.text, fg: inks[run.fg], bg: inks[run.bg] }))),
    )
}

const noSpans = (h: H, theme: Theme) =>
  h.box
    .style({ flexDirection: "column", flexShrink: 0 })
    .children(
      safeText(h, { fg: theme.text }, "No spans yet."),
      safeText(h, { fg: theme.textMuted }, "Each trace's spans appear here as bars on its own time axis."),
    )

const summaryLine = (
  h: H,
  theme: Theme,
  shown: { readonly pane: TimelinePane.TimelinePane; readonly keys: CommandKeys },
) => {
  const { pane } = shown
  const maybeKeys = Option.fromUndefinedOr(shown.keys[CommandMap.timeline_scope])

  const fitted = TimelinePane.fitSummary(
    pane.summary,
    Option.map(maybeKeys, (keys) => `${keys} ${pane.scopeAction}`),
    pane.summaryColumns,
  )

  const hint = Option.match(maybeKeys, {
    onNone: () => [],
    onSome: (keys) => [" · ", { text: keys, fg: theme.accent }, ` ${pane.scopeAction}`],
  })

  return textLine(h, { fg: theme.textMuted }, fitted.text, ...(fitted.withHint ? hint : []))
}

const spanRows = (h: H, theme: Theme, shown: TimelinePane.ShownRows) => {
  const { framing, columns, now } = shown.scale

  return Array.map(shown.entries, (entry) =>
    lazyElement(h, spanRow, entry, framing, columns, now, Option.contains(shown.selected, entry.node.spanId), theme),
  )
}

const spanTable = (h: H, theme: Theme, pane: TimelinePane.TimelinePane) => {
  const nameCells = pane.columns.name

  return [
    textLine(
      h,
      { fg: theme.textMuted },
      `${padEndToCells("Operation", nameCells)}${padEndToCells("Duration", TimelinePane.durationCells)}${padEndToCells("Outcome", TimelinePane.outcomeCells)}${pane.ruler}`,
    ),
    ...Option.match(pane.rows, { onNone: () => [], onSome: (shown) => spanRows(h, theme, shown) }),
    h.box.style({ flexGrow: 1 }),
    textLine(h, { fg: theme.textMuted }, overflowHint(pane.window)),
  ]
}

export const WaterfallPane = OpenTui.component({
  name: "WaterfallPane",
  props: Schema.Struct({
    focus: Pane,
    active: Schema.Boolean,
    /** The span under the Tree's cursor, whose trace the pane opens on until a key here chooses another. */
    treeSpan: Schema.String.pipe(Schema.Option),
  }),
  model: State.TimelineState,
  message: WaterfallMessage,
  events: WaterfallEvents,
  reads: { theme: Shared.Palette, keys: Shared.CommandKeys, terminal: Shared.TerminalSize },
})
  .make({
    init: () => State.initialState,
    onPropsChange: (props, previous) => (props.active && !previous.active ? WaterfallMessage.ShowedPane() : undefined),
    subscriptions: (pane) => [
      treeChanges,
      ...(pane.props.active && State.isLive(pane.model) ? [clockTicks] : []),
      onCommands<Message>({
        [CommandMap.timeline_next]: WaterfallMessage.MovedCursor({ by: 1 }),
        [CommandMap.timeline_prev]: WaterfallMessage.MovedCursor({ by: -1 }),
        [CommandMap.timeline_newest]: WaterfallMessage.WentToNewest(),
        [CommandMap.timeline_expand]: WaterfallMessage.ExpandedRow(),
        [CommandMap.timeline_collapse]: WaterfallMessage.CollapsedRow(),
        [CommandMap.timeline_zoom_in]: WaterfallMessage.ZoomedIn(),
        [CommandMap.timeline_zoom_out]: WaterfallMessage.ZoomedOut(),
        [CommandMap.timeline_pan_earlier]: WaterfallMessage.PannedEarlier(),
        [CommandMap.timeline_pan_later]: WaterfallMessage.PannedLater(),
        [CommandMap.timeline_fit]: WaterfallMessage.FittedWindow(),
        [CommandMap.timeline_follow]: WaterfallMessage.ToggledFollowing(),
        [CommandMap.timeline_scope]: WaterfallMessage.ToggledScope(),
        [CommandMap.timeline_location]: WaterfallMessage.PressedReveal(),
        ...(pane.props.active && {
          [CommandMap.details_down]: WaterfallMessage.MovedDetails({ by: 1 }),
          [CommandMap.details_up]: WaterfallMessage.MovedDetails({ by: -1 }),
          [CommandMap.value_copy]: WaterfallMessage.PressedCopy(),
          [CommandMap.location_reveal]: WaterfallMessage.PressedReveal(),
        }),
      }),
    ],
    update: ($, message) => {
      const { model, props } = $

      const changed = (next: State.TimelineState) => {
        const maybeRootId = State.selectedTraceRoot(next)
        const step = $.set(next)

        return Equal.equals(maybeRootId, State.selectedTraceRoot(model))
          ? step
          : step.emit(WaterfallEvents.SelectedTrace({ rootId: maybeRootId }))
      }

      const request = (requested: CommandRequest) => $.run(RequestCommand.make({ request: requested }))

      return WaterfallMessage.match(message, {
        ChangedTree: (change) =>
          changed(
            props.active
              ? State.treeChanged(model, { tree: change.tree, now: change.now, treeSpan: props.treeSpan })
              : State.treeChangedWhileHidden(model, change.tree, change.now),
          ),
        TickedClock: (tick) => State.clockTicked(model, tick.now),
        ShowedPane: () => changed(State.shown(model, props.treeSpan)),
        ResizedBody: (resize) => State.bodyResized(model, resize.body),
        MovedCursor: (move) => changed(State.cursorMoved(model, move.by)),
        WentToNewest: () => changed(State.wentToNewest(model)),
        ExpandedRow: () => changed(State.rowExpanded(model)),
        CollapsedRow: () => changed(State.rowCollapsed(model)),
        ZoomedIn: () => State.zoomedIn(model),
        ZoomedOut: () => State.zoomedOut(model),
        PannedEarlier: () => State.pannedEarlier(model),
        PannedLater: () => State.pannedLater(model),
        FittedWindow: () => State.windowFitted(model),
        ToggledFollowing: () => State.followToggled(model),
        ToggledScope: () => changed(State.scopeToggled(model)),
        MovedDetails: (move) => State.detailsMoved(model, move.by),
        PressedCopy: () =>
          request(
            CommandRequest.cases.Copy.make({
              selected:
                props.focus === "details" ? State.timelineDetailsSelected(model) : State.timelineSelected(model),
            }),
          ),
        PressedReveal: () => request(CommandRequest.cases.Reveal.make({ selected: State.timelineSelected(model) })),
      })
    },
    view: (h, model) => {
      const { theme, keys, terminal } = h.reads
      const pane = TimelinePane.timelinePane(model)

      return splitPane(
        h,
        {
          theme,
          keys,
          title: pane.title,
          layout: shownLayout(pane.layout, "row", terminal),
          focus: h.props.focus,
          onResize: (body) => WaterfallMessage.ResizedBody({ body }),
          details: pane.details,
          detailsTop: pane.detailsTop,
          detailsCursor: pane.detailsCursor,
        },
        summaryLine(h, theme, { pane, keys }),
        pane.layout.roomy && h.box.style({ height: 1, flexShrink: 0 }),
        pane.storeIsEmpty ? noSpans(h, theme) : spanTable(h, theme, pane),
      )
    },
  })
  .pipe(Component.provide([requestCommandLayer]))
