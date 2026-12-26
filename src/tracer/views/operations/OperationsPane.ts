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
import { warmSubtreeStats } from "@efftui/tracer/OperationStats.ts"
import type { Operation } from "@efftui/tracer/OperationStats.ts"
import { storeTrees } from "@efftui/tracer/SpanStore.ts"
import { SpanTreeSchema } from "@efftui/tracer/SpanTree.ts"
import { plural } from "@efftui/ui/display-text.ts"
import { lazyElement } from "@efftui/ui/lazy-element.ts"
import { overflowHint } from "@efftui/ui/overflow.ts"
import * as Shared from "@efftui/ui/shared.ts"
import { shownLayout, splitPane } from "@efftui/ui/split-pane.ts"
import { safeText, textLine } from "@efftui/ui/text.ts"

import * as OperationsTable from "./OperationsTable.ts"
import { operationsPane } from "./pane.ts"
import type { OperationsPane as OperationsPaneView } from "./pane.ts"
import * as State from "./state.ts"

type Message = typeof OperationsMessage.Type

export const OperationsMessage = UiSchema.TaggedEnum({
  ChangedTree: { tree: SpanTreeSchema },
  ShowedPane: {},
  ResizedBody: { body: Viewport },
  MovedCursor: { by: Schema.Int },
  WentToTop: {},
  PressedSort: {},
  PressedReverse: {},
  ScrolledDetails: { by: Schema.Int },
  PressedCopy: {},
  PressedReveal: {},
})

const treeChanges = Subscription.make(
  "SpanStore.trees",
  storeTrees(warmSubtreeStats).pipe(Stream.map((tree) => OperationsMessage.ChangedTree({ tree }))),
)

type H = OpenTui.H<Message>

const inks = (theme: Theme, row: HexColor): Record<OperationsTable.Ink, HexColor> => ({
  text: theme.text,
  muted: theme.textMuted,
  accent: theme.accent,
  error: theme.error,
  running: theme.info,
  bar: theme.primary,
  row,
})

const segmentsRow = (
  h: H,
  theme: Theme,
  row: {
    readonly key: string
    readonly segments: ReadonlyArray<OperationsTable.Segment>
    readonly background: HexColor
  },
) => {
  const colors = inks(theme, row.background)
  const drawn = Array.filter(row.segments, (segment) => segment.text.length > 0)

  return h.box
    .key(row.key)
    .style({ height: 1, flexShrink: 0, backgroundColor: row.background })
    .children(
      safeText(
        h,
        { wrapMode: "none", truncate: true },
        ...Array.map(drawn, (segment) => ({ text: segment.text, fg: colors[segment.fg], bg: colors[segment.bg] })),
      ),
    )
}

const operationRow = (
  h: H,
  operation: Operation,
  columns: OperationsTable.TableLayout,
  longestTotal: number,
  underCursor: boolean,
  theme: Theme,
) =>
  segmentsRow(h, theme, {
    key: `operation ${operation.name}`,
    segments: OperationsTable.tableRow(operation, columns, longestTotal),
    background: underCursor ? theme.selection : theme.background,
  })

const noSpans = (h: H, theme: Theme) =>
  h.box
    .style({ flexDirection: "column", flexShrink: 0 })
    .children(
      safeText(h, { fg: theme.text }, "No spans yet."),
      safeText(h, { fg: theme.textMuted }, "Each span name gets a row of counts, error rates and latencies here."),
    )

const summaryText = (pane: OperationsPaneView) =>
  Array.join(
    [plural(pane.operationCount, "name"), plural(pane.spanCount, "span"), pane.sortLabel, pane.columnNotes],
    " · ",
  )

const operationsTable = (h: H, theme: Theme, pane: OperationsPaneView) => [
  segmentsRow(h, theme, { key: "header", segments: pane.header, background: theme.background }),
  ...Array.map(pane.rows, (operation, index) =>
    lazyElement(h, operationRow, operation, pane.columns, pane.longestTotal, index === pane.cursor, theme),
  ),
  h.box.style({ flexGrow: 1 }),
  textLine(h, { fg: theme.textMuted }, overflowHint(pane.window)),
]

export const OperationsPane = OpenTui.component({
  name: "OperationsPane",
  props: Schema.Struct({ focus: Pane, active: Schema.Boolean }),
  model: State.OperationsState,
  message: OperationsMessage,
  reads: { theme: Shared.Palette, keys: Shared.CommandKeys, terminal: Shared.TerminalSize },
})
  .make({
    init: () => State.initialState,
    onPropsChange: (props, previous) => (props.active && !previous.active ? OperationsMessage.ShowedPane() : undefined),
    subscriptions: (pane) => [
      treeChanges,
      onCommands<Message>({
        [CommandMap.operations_next]: OperationsMessage.MovedCursor({ by: 1 }),
        [CommandMap.operations_prev]: OperationsMessage.MovedCursor({ by: -1 }),
        [CommandMap.operations_top]: OperationsMessage.WentToTop(),
        [CommandMap.operations_sort]: OperationsMessage.PressedSort(),
        [CommandMap.operations_reverse]: OperationsMessage.PressedReverse(),
        ...(pane.props.active && {
          [CommandMap.details_down]: OperationsMessage.ScrolledDetails({ by: 1 }),
          [CommandMap.details_up]: OperationsMessage.ScrolledDetails({ by: -1 }),
          [CommandMap.value_copy]: OperationsMessage.PressedCopy(),
          [CommandMap.location_reveal]: OperationsMessage.PressedReveal(),
        }),
      }),
    ],
    update: ($, message) => {
      const { model } = $

      const request = (requested: CommandRequest) => $.run(RequestCommand.make({ request: requested }))

      return OperationsMessage.match(message, {
        ChangedTree: (change) =>
          $.props.active ? State.treeChanged(model, change.tree) : State.treeChangedWhileHidden(model, change.tree),
        ShowedPane: () => State.shown(model),
        ResizedBody: (resize) => State.bodyResized(model, resize.body),
        MovedCursor: (move) => State.cursorMoved(model, move.by),
        WentToTop: () => State.wentToTop(model),
        PressedSort: () => State.sortedByNext(model),
        PressedReverse: () => State.sortReversed(model),
        ScrolledDetails: (scroll) => State.detailsScrolled(model, scroll.by),
        PressedCopy: () => request(CommandRequest.cases.Copy.make({ selected: State.operationsSelected(model) })),
        PressedReveal: () => request(CommandRequest.cases.Reveal.make({ selected: State.operationsSelected(model) })),
      })
    },
    view: (h, model) => {
      const { theme, keys, terminal } = h.reads
      const pane = operationsPane(model)

      return splitPane(
        h,
        {
          theme,
          keys,
          title: "Operations · by span name",
          layout: shownLayout(pane.layout, "row", terminal),
          focus: h.props.focus,
          onResize: (body) => OperationsMessage.ResizedBody({ body }),
          details: pane.details,
          detailsTop: pane.detailsTop,
          detailsCursor: Option.none(),
        },
        textLine(h, { fg: theme.textMuted }, summaryText(pane)),
        pane.layout.roomy && h.box.style({ height: 1, flexShrink: 0 }),
        pane.window.total === 0 ? noSpans(h, theme) : operationsTable(h, theme, pane),
      )
    },
  })
  .pipe(Component.provide([requestCommandLayer]))
