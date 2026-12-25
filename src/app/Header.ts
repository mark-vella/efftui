import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as Subscription from "effect/ui/Subscription"
import * as UiSchema from "effect/ui/UiSchema"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import { ServerView } from "@efftui/clients/server-view.ts"
import { ClientsView } from "@efftui/devtools/domain.ts"
import type { CommandKeys } from "@efftui/keymap/command-keys.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import type { CommandId } from "@efftui/keymap/keybind.ts"
import type { Theme } from "@efftui/theme/palette.ts"
import { storeTrees } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import * as DisplayText from "@efftui/ui/display-text.ts"
import { headerRows } from "@efftui/ui/layout-budget.ts"
import * as Shared from "@efftui/ui/shared.ts"
import * as Text from "@efftui/ui/text.ts"
import { TextAttributes } from "@opentui/core"

import * as Surfaces from "./surfaces.ts"
import * as Views from "./views.ts"

type HeaderProps = typeof HeaderProps.Type

const HeaderProps = Schema.Struct({
  surface: Surfaces.SurfaceId,
  views: Views.CurrentViews,
  server: ServerView.pipe(Schema.Option),
  clients: ClientsView,
})

type Message = typeof HeaderMessage.Type

const HeaderMessage = UiSchema.TaggedEnum({ ChangedSpans: { traces: Schema.Int, reported: Schema.Int } })

type HeaderModel = typeof HeaderModel.Type

const HeaderModel = Schema.Struct({ traces: Schema.Int, reported: Schema.Int })

const spanChanges = Subscription.make(
  "SpanStore.trees",
  storeTrees().pipe(
    Stream.map((tree) => {
      const { traces, reported } = SpanTree.spanCounts(tree)

      return HeaderMessage.ChangedSpans({ traces, reported })
    }),
  ),
)

type H = OpenTui.H<Message>

const VIEW_SEPARATOR = " · "

const legendOf = (
  keys: CommandKeys,
  legend: { readonly first: CommandId; readonly second: CommandId; readonly label: string },
) =>
  Function.pipe(
    [Option.fromUndefinedOr(keys[legend.first]), Option.fromUndefinedOr(keys[legend.second])],
    Array.getSomes,
    Array.append(legend.label),
    Array.join(" "),
  )

const serverState = (theme: Theme) =>
  ServerView.match({
    Initializing: () => ({ color: theme.textMuted, text: "server initializing" }),
    Stopped: () => ({ color: theme.warning, text: "server stopped" }),
    Starting: (starting) => ({ color: theme.info, text: `server starting on :${starting.port}` }),
    Listening: (listening) => ({ color: theme.success, text: `server listening on :${listening.port}` }),
    Failed: (failed) => ({ color: theme.error, text: `server failed on :${failed.port}` }),
  })

const BRAND = " efftui "

const SEPARATOR = " · "

const fittingSegments = (segments: ReadonlyArray<string>, room: number) =>
  Array.reduce(segments, { kept: Array.empty<string>(), left: room }, (fitting, segment) => {
    const cells = DisplayText.cellWidth(SEPARATOR) + DisplayText.cellWidth(segment)

    return cells <= fitting.left
      ? { kept: [...fitting.kept, segment], left: fitting.left - cells }
      : { kept: fitting.kept, left: 0 }
  })

const countSegments = (counts: HeaderModel) =>
  counts.traces === 0 ? [] : [DisplayText.plural(counts.traces, "trace"), DisplayText.plural(counts.reported, "span")]

const fewestClientCells = 6

const activeClient = (view: ClientsView) =>
  Option.flatMap(view.active, (id) => Array.findFirst(view.clients, (client) => client.id === id))

const statusRow = (
  h: H,
  theme: Theme,
  shown: { readonly props: HeaderProps; readonly counts: HeaderModel; readonly columns: number },
) => {
  const { server, clients } = shown.props

  const state = Option.match(server, {
    onNone: () => ({ color: theme.warning, text: "server state unknown" }),
    onSome: serverState(theme),
  })

  const segments = [
    ...(Option.exists(server, ServerView.isAnyOf(["Listening"]))
      ? [DisplayText.plural(clients.clients.length, "client")]
      : []),
    ...countSegments(shown.counts),
  ]

  const fitting = fittingSegments(
    segments,
    shown.columns - DisplayText.cellWidth(BRAND) - 1 - DisplayText.cellWidth(state.text),
  )

  const clientRoom = fitting.left - DisplayText.cellWidth(SEPARATOR)

  const maybeClient = activeClient(clients).pipe(
    Option.map((client) => DisplayText.endEllipsis(client.name, clientRoom)),
    Option.filter(() => clientRoom >= fewestClientCells),
  )

  return Text.textLine(
    h,
    { fg: theme.textMuted },
    { text: BRAND, fg: theme.primary, attributes: TextAttributes.BOLD },
    " ",
    ...maybeClient.pipe(
      Option.map((name): Text.Run => ({ text: `${name}${SEPARATOR}`, fg: theme.text })),
      Option.toArray,
    ),
    { text: state.text, fg: state.color },
    ...Array.map(fitting.kept, (segment) => `${SEPARATOR}${segment}`),
  )
}

const legendRow = (
  h: H,
  row: { readonly theme: Theme; readonly legend: string; readonly runs: ReadonlyArray<Text.Run> },
) => {
  const { theme, legend, runs } = row

  return h.box
    .style({ height: 1, flexShrink: 0, flexDirection: "row" })
    .children(
      Text.safeText(h, { flexShrink: 1, wrapMode: "none", truncate: true, fg: theme.textMuted }, ...runs),
      h.box.style({ flexGrow: 1 }),
      Text.safeText(h, { flexShrink: 0, wrapMode: "none", fg: theme.textMuted }, `${legend} `),
    )
}

type ShownRow = { readonly theme: Theme; readonly keys: CommandKeys; readonly props: HeaderProps }

const sectionRow = (h: H, row: ShownRow) => {
  const { theme, keys, props } = row

  return legendRow(h, {
    theme,
    legend: legendOf(keys, { first: CommandMap.surface_prev, second: CommandMap.surface_next, label: "section" }),
    runs: [
      " ",
      ...Array.map(Surfaces.surfaceOrder, (id): Text.Run => {
        const text = ` ${Surfaces.surfaces[id].sectionLabel} `

        return id === props.surface
          ? { text, fg: theme.text, bg: theme.selection, attributes: TextAttributes.BOLD }
          : text
      }),
    ],
  })
}

const viewRow = (h: H, row: ShownRow) => {
  const { theme, keys, props } = row
  const { surface } = props
  const shown = props.views[surface]
  const all = Views.viewsOf(surface)
  const switches = Views.switchesViews(surface)
  const stepLegend = legendOf(keys, { first: CommandMap.view_next, second: CommandMap.view_prev, label: "view" })
  const legend = switches ? `${stepLegend} ${all.indexOf(shown) + 1}/${all.length}` : "only view"
  const attributes = switches ? TextAttributes.BOLD | TextAttributes.UNDERLINE : TextAttributes.NONE

  return legendRow(h, {
    theme,
    legend,
    runs: [
      "   ",
      ...Array.flatMap(all, (view, index): ReadonlyArray<Text.Run> => {
        const { title } = Views.views[view]

        return [
          index === 0 ? "" : VIEW_SEPARATOR,
          view === shown ? { text: title, fg: theme.accent, attributes } : title,
        ]
      }),
    ],
  })
}

/** The rows above the panes: the server, its clients and the spans, then the sections, then the section's views. */
export const Header = OpenTui.component({
  name: "Header",
  props: HeaderProps,
  model: HeaderModel,
  message: HeaderMessage,
  reads: { theme: Shared.Palette, keys: Shared.CommandKeys, terminal: Shared.TerminalSize },
}).make({
  init: () => ({ traces: 0, reported: 0 }),
  subscriptions: () => [spanChanges],
  update: ($, message) =>
    HeaderMessage.match(message, {
      ChangedSpans: (change) => $.evolve({ traces: change.traces, reported: change.reported }),
    }),
  view: (h, model) => {
    const { theme, keys, terminal } = h.reads

    return h.box
      .style({ height: headerRows, flexShrink: 0, flexDirection: "column" })
      .children(
        statusRow(h, theme, { props: h.props, counts: model, columns: terminal.columns }),
        sectionRow(h, { theme, keys, props: h.props }),
        viewRow(h, { theme, keys, props: h.props }),
        h.box.style({ height: 1, flexShrink: 0 }),
      )
  },
})
