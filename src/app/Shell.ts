import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import type * as AsyncResult from "effect/reactivity/AsyncResult"
import * as Component from "effect/ui/Component"
import * as Subscription from "effect/ui/Subscription"
import * as UiSchema from "effect/ui/UiSchema"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import { ServerView } from "@efftui/clients/server-view.ts"
import { ClientsEvents, ClientsPane } from "@efftui/clients/views/list/ClientsPane.ts"
import { NoticeLine } from "@efftui/commands/NoticeLine.ts"
import { ForeignClaim, initialSession, sessionView, SessionView } from "@efftui/debug/session.ts"
import { DebugSection, DebugSectionEvents } from "@efftui/debug/wiring.ts"
import { ClientsView } from "@efftui/devtools/domain.ts"
import { onCommands } from "@efftui/keymap/KeyCommands.ts"
import { SwitchKeyLayers } from "@efftui/keymap/KeyLayers.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import { MetricsSection } from "@efftui/metrics/wiring.ts"
import { FlamePane } from "@efftui/tracer/views/flame/FlamePane.ts"
import { HeatmapPane } from "@efftui/tracer/views/heatmap/HeatmapPane.ts"
import { OperationsPane } from "@efftui/tracer/views/operations/OperationsPane.ts"
import { TracerEvents, TracerPane } from "@efftui/tracer/views/tree/TracerPane.ts"
import { WaterfallEvents, WaterfallPane } from "@efftui/tracer/views/waterfall/WaterfallPane.ts"
import { AttachDialog } from "@efftui/ui/AttachDialog.ts"
import { HelpPanel } from "@efftui/ui/HelpPanel.ts"
import { StatusLine } from "@efftui/ui/StatusLine.ts"
import { ThemePicker } from "@efftui/ui/ThemePicker.ts"
import { crashedLine, crashedPane } from "@efftui/ui/crashed-pane.ts"
import { headerRows } from "@efftui/ui/layout-budget.ts"
import { reconnectBanner } from "@efftui/ui/reconnect-banner.ts"
import * as Shared from "@efftui/ui/shared.ts"
import { safeText } from "@efftui/ui/text.ts"
import { whichKeyPanel } from "@efftui/ui/which-key.ts"

import { Header } from "./Header.ts"
import { SessionLink } from "./atoms.ts"
import * as State from "./state.ts"
import { SurfaceId } from "./surfaces.ts"
import { ViewId } from "./views.ts"

/** The component that draws the current view. */
const shownPane = ({ surface, views }: State.AppState) =>
  Match.value(surface).pipe(
    Match.when("clients", () => "clients" as const),
    Match.when("metrics", () => "metrics" as const),
    Match.when("tracer", () => views.tracer),
    Match.whenOr("context", "span-stack", "fibers", "breakpoints", () => "debug" as const),
    Match.exhaustive,
  )

type ShellMessage = typeof ShellMessage.Type

const CrashedReaders = UiSchema.TaggedEnum({ CrashedClients: {}, CrashedDebug: {} })

const Offset = Schema.Literals([1, -1])

const ShellKeys = UiSchema.TaggedEnum({
  MovedPane: { offset: Offset },
  MovedSurface: { offset: Offset },
  MovedView: { offset: Offset },
  ChoseSurface: { surface: SurfaceId },
  ChoseView: { surface: SurfaceId, view: ViewId },
  ToggledHelp: {},
  OpenedOverlay: { overlay: State.Overlay },
  ClosedOverlay: {},
})

const ShellMessage = Schema.Union([
  TracerEvents,
  WaterfallEvents,
  ClientsEvents,
  DebugSectionEvents,
  CrashedReaders,
  ShellKeys,
])

/** Turns the keys of an open overlay off when the shell crashes, so that the keys that quit work. */
const closeOverlaysAtEnd = Subscription.make(
  "closeOverlaysAtEnd",
  Stream.never.pipe(
    Stream.ensuring(SwitchKeyLayers.pipe(Effect.flatMap((switchLayers) => switchLayers({ at: State.initialState })))),
  ),
)

/**
 * `at` is where the user is. The rest is what more than one part of the screen shows: the server, the clients and the
 * debug session, the span under the Tree's cursor, and the trace the Waterfall has selected. The pane that reads a fact
 * sends it up, and the others get it as props, so they show it in the same frame. `server` and `session` are `None` once
 * their pane crashed: nothing reads them any more.
 */
const ShellModel = Schema.Struct({
  at: State.AppState,
  server: Schema.Option(ServerView),
  clients: ClientsView,
  session: Schema.Option(SessionView),
  claims: Schema.Array(ForeignClaim),
  treeSpan: Schema.Option(Schema.String),
  waterfallTrace: Schema.Option(Schema.String),
})

const noClients: ClientsView = { clients: [], active: Option.none() }

/** The whole screen: the header, the current view, the lines below it and the overlay on top. */
export const Shell = OpenTui.component({
  name: "Shell",
  props: Schema.Struct({ problem: Schema.Option(Schema.String) }),
  model: ShellModel,
  message: ShellMessage,
  reads: { theme: Shared.Palette, link: SessionLink, whichKey: Shared.WhichKey },
  // Bound children, so a pane keeps its state and its subscriptions while another view shows.
  children: (shell) => {
    const { surface, views, focus } = shell.model.at
    const { server, clients, session, claims, treeSpan, waterfallTrace } = shell.model
    const shown = shownPane(shell.model.at)

    return {
      header: Component.child(Header, { props: { surface, views, server, clients } }),
      clients: Component.child(ClientsPane, {
        props: { focus, active: shown === "clients" },
        onEmit: (event) => event,
        onFailure: (): ShellMessage => CrashedReaders.CrashedClients(),
      }),
      tree: Component.child(TracerPane, {
        props: { focus, active: shown === "tree" },
        onEmit: (event) => event,
      }),
      operations: Component.child(OperationsPane, {
        props: { focus, active: shown === "operations" },
      }),
      heatmap: Component.child(HeatmapPane, { props: { focus, active: shown === "heatmap" } }),
      metrics: Component.child(MetricsSection, {
        props: { view: views.metrics, focus, active: shown === "metrics" },
      }),
      debug: Component.child(DebugSection, {
        props: { surface, focus },
        onEmit: (event) => event,
        onFailure: (): ShellMessage => CrashedReaders.CrashedDebug(),
      }),
      waterfall: Component.child(WaterfallPane, {
        props: { focus, active: shown === "waterfall", treeSpan },
        onEmit: (event) => event,
      }),
      flame: Component.child(FlamePane, { props: { focus, active: shown === "flame", waterfallTrace } }),
      notice: Component.child(NoticeLine),
      status: Component.child(StatusLine, { props: { session, claims } }),
      help: Component.child(HelpPanel),
      attach: Component.child(AttachDialog),
      themes: Component.child(ThemePicker),
    }
  },
}).make({
  init: ($) =>
    $.set({
      at: State.initialState,
      server: Option.some(ServerView.cases.Initializing.make({})),
      clients: noClients,
      session: Option.some(sessionView(initialSession)),
      claims: [],
      treeSpan: Option.none(),
      waterfallTrace: Option.none(),
    }).run(SwitchKeyLayers.make({ at: State.initialState })),
  subscriptions: () => [
    closeOverlaysAtEnd,
    onCommands<ShellMessage>({
      [CommandMap.pane_next]: ShellKeys.MovedPane({ offset: 1 }),
      [CommandMap.pane_prev]: ShellKeys.MovedPane({ offset: -1 }),
      [CommandMap.surface_next]: ShellKeys.MovedSurface({ offset: 1 }),
      [CommandMap.surface_prev]: ShellKeys.MovedSurface({ offset: -1 }),
      [CommandMap.view_next]: ShellKeys.MovedView({ offset: 1 }),
      [CommandMap.view_prev]: ShellKeys.MovedView({ offset: -1 }),
      [CommandMap.go_clients]: ShellKeys.ChoseSurface({ surface: "clients" }),
      [CommandMap.go_tracer]: ShellKeys.ChoseSurface({ surface: "tracer" }),
      [CommandMap.go_metrics]: ShellKeys.ChoseSurface({ surface: "metrics" }),
      [CommandMap.go_context]: ShellKeys.ChoseSurface({ surface: "context" }),
      [CommandMap.go_span_stack]: ShellKeys.ChoseSurface({ surface: "span-stack" }),
      [CommandMap.go_fibers]: ShellKeys.ChoseSurface({ surface: "fibers" }),
      [CommandMap.go_breakpoints]: ShellKeys.ChoseSurface({ surface: "breakpoints" }),
      [CommandMap.go_tracer_extended]: ShellKeys.ChoseView({ surface: "tracer", view: "waterfall" }),
      [CommandMap.help_toggle]: ShellKeys.ToggledHelp(),
      [CommandMap.mode_pop]: ShellKeys.ClosedOverlay(),
      [CommandMap.debug_attach]: ShellKeys.OpenedOverlay({ overlay: "attach" }),
      [CommandMap.attach_submit]: ShellKeys.ClosedOverlay(),
      [CommandMap.attach_cancel]: ShellKeys.ClosedOverlay(),
      [CommandMap.theme_pick]: ShellKeys.OpenedOverlay({ overlay: "themes" }),
      [CommandMap.theme_submit]: ShellKeys.ClosedOverlay(),
      [CommandMap.theme_cancel]: ShellKeys.ClosedOverlay(),
    }),
  ],
  update: ($, message) => {
    const move = (step: State.Step) => {
      const at = step($.model.at)

      return $.evolve({ at }).run(SwitchKeyLayers.make({ at }))
    }

    return Match.valueTags(message, {
      MovedPane: ({ offset }) => move(State.stepPane(offset)),
      MovedSurface: ({ offset }) => move(State.stepSurface(offset)),
      MovedView: ({ offset }) => move(State.stepView(offset)),
      ChoseSurface: ({ surface }) => move(State.showSurface(surface)),
      ChoseView: ({ surface, view }) => move(State.showView({ surface, view })),
      ToggledHelp: () => move(State.toggleHelp),
      OpenedOverlay: ({ overlay }) => move(State.openOverlay(overlay)),
      ClosedOverlay: () => move(State.popMode),
      SelectedSpan: ({ spanId }) => $.evolve({ treeSpan: spanId }),
      SelectedTrace: ({ rootId }) => $.evolve({ waterfallTrace: rootId }),
      ChangedServer: (change) => $.evolve({ server: Option.some(change.server) }),
      ChangedClients: (change) => $.evolve({ clients: change.view }),
      ChangedSession: (change) => $.evolve({ session: Option.some(change.view), claims: change.claims }),
      CrashedClients: () => $.evolve({ server: Option.none(), clients: noClients }),
      CrashedDebug: () => $.evolve({ session: Option.none(), claims: [] }),
    })
  },
  view: (h, { at }) => {
    const { theme, link, whichKey } = h.reads
    const pane = (crash: AsyncResult.Failure<never, unknown>) => crashedPane({ h, theme, crash })

    const line = (rows: number) => (crash: AsyncResult.Failure<never, unknown>) =>
      crashedLine({ h, theme, crash, rows })

    return h.box
      .style({ width: "100%", height: "100%", flexDirection: "column", backgroundColor: theme.background })
      .children(
        h.children.header({ fallback: line(headerRows) }),
        h.box.style({ flexGrow: 1, flexDirection: "row" }).children(h.children[shownPane(at)]({ fallback: pane })),
        h.children.notice({ fallback: line(1) }),
        Option.match(h.props.problem, {
          onNone: () => null,
          onSome: (problem) =>
            h.box
              .style({ flexShrink: 0, paddingLeft: 1, backgroundColor: theme.backgroundPanel })
              .children(safeText(h, { fg: theme.error }, problem)),
        }),
        h.children.status({ fallback: line(1) }),
        reconnectBanner({ h, theme, link }),
        Match.value(State.topMode(at)).pipe(
          Match.when("base", () => null),
          Match.when("help", () => h.children.help({ fallback: pane })),
          Match.when("attach", () => h.children.attach({ fallback: pane })),
          Match.when("themes", () => h.children.themes({ fallback: pane })),
          Match.exhaustive,
        ),
        Option.match(whichKey, { onNone: () => null, onSome: (menu) => whichKeyPanel({ h, theme, menu }) }),
      )
  },
})
