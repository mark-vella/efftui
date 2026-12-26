import * as Array from "effect/Array"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Number from "effect/Number"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as Command from "effect/ui/Command"
import * as Component from "effect/ui/Component"
import * as Subscription from "effect/ui/Subscription"
import * as UiSchema from "effect/ui/UiSchema"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import { Pane } from "@efftui/app/machine.ts"
import { Viewport } from "@efftui/app/scroll.ts"
import * as CommandRequests from "@efftui/commands/CommandRequests.ts"
import { RequestCommand, requestCommandLayer } from "@efftui/commands/RequestCommand.ts"
import { onCommands } from "@efftui/keymap/KeyCommands.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import type { HexColor, Theme } from "@efftui/theme/palette.ts"
import * as SpanStore from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { durationText, outcomeOf } from "@efftui/tracer/span-text.ts"
import type { Expansion, Outcome } from "@efftui/tracer/span-text.ts"
import { padEndToCells } from "@efftui/ui/display-text.ts"
import { inside } from "@efftui/ui/layout-budget.ts"
import { overflowHint } from "@efftui/ui/overflow.ts"
import * as Shared from "@efftui/ui/shared.ts"
import { shownLayout, splitPane } from "@efftui/ui/split-pane.ts"
import { safeText, textLine } from "@efftui/ui/text.ts"

import { tracerPane } from "./pane.ts"
import type { TracerPane as TracerPaneView } from "./pane.ts"
import { summaryLine } from "./rows.ts"
import type { TracerRow } from "./rows.ts"
import * as State from "./state.ts"

type Message = typeof TracerMessage.Type

export const TracerMessage = UiSchema.TaggedEnum({
  ChangedTree: { tree: SpanTree.SpanTreeSchema, now: Schema.BigInt },
  TickedClock: { now: Schema.BigInt },
  ResizedBody: { body: Viewport },
  MovedCursor: { by: Schema.Int },
  WentToNewest: {},
  ExpandedRow: {},
  CollapsedRow: {},
  ToggledRow: {},
  MovedDetails: { by: Schema.Int },
  PressedReset: {},
  CompletedResetSpans: {},
  PressedCopy: {},
  PressedReveal: {},
})

export const TracerEvents = UiSchema.TaggedEnum({
  SelectedSpan: { spanId: Schema.Option(Schema.String) },
})

export type TracerModel = typeof TracerModel.Type

export const TracerModel = Schema.Struct({ ...State.TracerState.fields, resetting: Schema.Boolean })

/** Empties the span store. */
class ResetSpans extends Command.Service<ResetSpans>()("tracer/ResetSpans", { success: TracerMessage }) {}

const resetSpansLayer = ResetSpans.toLayer(
  Effect.gen(function* () {
    const store = yield* SpanStore.SpanStore
    const requests = yield* CommandRequests.CommandRequests

    return () =>
      store.reset.pipe(
        CommandRequests.reportSessionFailure,
        Effect.provideService(CommandRequests.CommandRequests, requests),
        Effect.exit,
        Effect.as(TracerMessage.CompletedResetSpans()),
      )
  }),
)

const treeChanges = Subscription.make(
  "SpanStore.trees",
  SpanStore.storeTrees().pipe(
    Stream.mapEffect((tree) => Effect.map(Clock.currentTimeNanos, (now) => TracerMessage.ChangedTree({ tree, now }))),
  ),
)

const clockTicks = Subscription.make(
  "spanClock",
  SpanStore.spanClock.pipe(Stream.map((now) => TracerMessage.TickedClock({ now }))),
)

type H = OpenTui.H<Message>

const markers: Record<Expansion, string> = { collapsed: "▸", expanded: "▾", leaf: "·" }

const outcomeText: Record<Outcome, string> = {
  running: "RUNNING",
  lastSeen: "LAST SEEN",
  succeeded: "OK",
  failed: "FAILED",
  external: "EXTERNAL",
}

const outcomeColors = (theme: Theme): Record<Outcome, HexColor> => ({
  running: theme.info,
  lastSeen: theme.warning,
  succeeded: theme.success,
  failed: theme.error,
  external: theme.textMuted,
})

const DURATION_CELLS = 12

const OUTCOME_CELLS = 9

const spanRow = (
  h: H,
  theme: Theme,
  shown: { readonly row: TracerRow; readonly now: bigint; readonly underCursor: boolean },
) => {
  const { row } = shown
  const outcome = outcomeOf(row.status)
  const cell = { wrapMode: "none", flexShrink: 0 } as const

  return h.box
    .key(row.spanId)
    .style({
      height: 1,
      flexShrink: 0,
      flexDirection: "row",
      backgroundColor: shown.underCursor ? theme.selection : theme.background,
    })
    .children(
      safeText(
        h,
        { wrapMode: "none", flexShrink: 1, flexGrow: 1, truncate: true, fg: theme.text },
        `${"  ".repeat(row.depth)}${markers[row.expansion]} ${row.label}`,
      ),
      safeText(
        h,
        { ...cell, width: DURATION_CELLS - 1, truncate: true, fg: theme.text },
        durationText(row.status, shown.now),
      ),
      safeText(h, { ...cell, width: OUTCOME_CELLS + 1, fg: outcomeColors(theme)[outcome] }, ` ${outcomeText[outcome]}`),
    )
}

const noSpans = (h: H, theme: Theme) =>
  h.box
    .style({ flexDirection: "column", flexShrink: 0 })
    .children(
      safeText(h, { fg: theme.text }, "No spans yet."),
      safeText(h, { fg: theme.textMuted }, "Spans from every connected app appear here as they start and end."),
    )

const spanTable = (h: H, theme: Theme, table: { readonly pane: TracerPaneView; readonly columns: number }) => {
  const { pane, columns } = table
  const nameCells = Number.max(columns - DURATION_CELLS - OUTCOME_CELLS, 0)

  return [
    textLine(
      h,
      { fg: theme.textMuted },
      `${padEndToCells("Operation", nameCells)}${padEndToCells("Duration", DURATION_CELLS)}Outcome`,
    ),
    ...Array.map(pane.rows, (row, index) =>
      spanRow(h, theme, { row, now: pane.now, underCursor: index === pane.cursor }),
    ),
    h.box.style({ flexGrow: 1 }),
    textLine(h, { fg: theme.textMuted }, overflowHint(pane.window)),
  ]
}

export const TracerPane = OpenTui.component({
  name: "TracerPane",
  props: Schema.Struct({ focus: Pane, active: Schema.Boolean }),
  model: TracerModel,
  message: TracerMessage,
  events: TracerEvents,
  reads: { theme: Shared.Palette, keys: Shared.CommandKeys, terminal: Shared.TerminalSize },
})
  .make({
    init: () => ({ ...State.initialState, resetting: false }),
    subscriptions: (pane) => [
      treeChanges,
      ...(pane.props.active && State.isTicking(pane.model) ? [clockTicks] : []),
      onCommands<Message>({
        [CommandMap.tracer_next]: TracerMessage.MovedCursor({ by: 1 }),
        [CommandMap.tracer_prev]: TracerMessage.MovedCursor({ by: -1 }),
        [CommandMap.tracer_newest]: TracerMessage.WentToNewest(),
        [CommandMap.tracer_expand]: TracerMessage.ExpandedRow(),
        [CommandMap.tracer_collapse]: TracerMessage.CollapsedRow(),
        [CommandMap.tracer_toggle]: TracerMessage.ToggledRow(),
        [CommandMap.tracer_reset]: TracerMessage.PressedReset(),
        ...(pane.props.active && {
          [CommandMap.details_down]: TracerMessage.MovedDetails({ by: 1 }),
          [CommandMap.details_up]: TracerMessage.MovedDetails({ by: -1 }),
          [CommandMap.value_copy]: TracerMessage.PressedCopy(),
          [CommandMap.location_reveal]: TracerMessage.PressedReveal(),
        }),
      }),
    ],
    update: ($, message) => {
      const { model } = $

      const changed = (next: State.TracerState) => {
        const maybeSpanId = State.selectedSpanId(next)
        const step = $.evolve(next)

        return Equal.equals(maybeSpanId, State.selectedSpanId(model))
          ? step
          : step.emit(TracerEvents.SelectedSpan({ spanId: maybeSpanId }))
      }

      const request = (requested: CommandRequests.CommandRequest) => $.run(RequestCommand.make({ request: requested }))

      return TracerMessage.match(message, {
        ChangedTree: (change) => changed(State.treeChanged(model, change.tree, change.now)),
        TickedClock: (tick) => $.evolve({ now: tick.now }),
        ResizedBody: (resize) => changed(State.bodyResized(model, resize.body)),
        MovedCursor: (move) => changed(State.cursorMoved(model, move.by)),
        WentToNewest: () => changed(State.wentToNewest(model)),
        ExpandedRow: () => changed(State.rowExpanded(model)),
        CollapsedRow: () => changed(State.rowCollapsed(model)),
        ToggledRow: () => changed(State.rowToggled(model)),
        MovedDetails: (move) => changed(State.detailsMoved(model, move.by)),
        PressedReset: () =>
          model.resetting
            ? model
            : changed(State.startedAfresh(model)).evolve({ resetting: true }).run(ResetSpans.make()),
        CompletedResetSpans: () => $.evolve({ resetting: false }),
        PressedCopy: () =>
          request(
            CommandRequests.CommandRequest.cases.Copy.make({
              selected: $.props.focus === "details" ? State.tracerDetailsSelected(model) : State.tracerSelected(model),
            }),
          ),
        PressedReveal: () =>
          request(CommandRequests.CommandRequest.cases.Reveal.make({ selected: State.tracerSelected(model) })),
      })
    },
    view: (h, model) => {
      const { theme, keys, terminal } = h.reads
      const pane = tracerPane(model)
      const { columns } = inside(pane.layout.main, pane.layout.roomy)
      const layout = shownLayout(pane.layout, "row", terminal)

      return splitPane(
        h,
        {
          theme,
          keys,
          title: "Tree · newest first",
          layout,
          focus: h.props.focus,
          onResize: (body) => TracerMessage.ResizedBody({ body }),
          details: pane.details,
          detailsTop: pane.detailsTop,
          detailsCursor: pane.detailsCursor,
        },
        textLine(
          h,
          { fg: theme.textMuted },
          summaryLine(SpanTree.spanCounts(model.tree), columns > 0 ? columns : globalThis.Number.POSITIVE_INFINITY),
        ),
        pane.layout.roomy && h.box.style({ height: 1, flexShrink: 0 }),
        pane.window.total === 0 ? noSpans(h, theme) : spanTable(h, theme, { pane, columns }),
      )
    },
  })
  .pipe(Component.provide([resetSpansLayer, requestCommandLayer]))
