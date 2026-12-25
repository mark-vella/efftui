import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type * as AsyncResult from "effect/reactivity/AsyncResult"
import * as AtomRegistry from "effect/reactivity/AtomRegistry"
import * as Component from "effect/ui/Component"
import * as Renderer from "effect/ui/Renderer"
import * as UiSchema from "effect/ui/UiSchema"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import * as OpenTuiHost from "@effect/ui-opentui/OpenTuiHost"
import { ServerView } from "@efftui/clients/server-view.ts"
import { ClientsEvents, ClientsPane } from "@efftui/clients/views/list/ClientsPane.ts"
import { NoticeLine } from "@efftui/commands/NoticeLine.ts"
import { ForeignClaim, initialSession, sessionView, SessionView } from "@efftui/debug/session.ts"
import { DebugSection, DebugSectionEvents } from "@efftui/debug/wiring.ts"
import { ClientsView } from "@efftui/devtools/domain.ts"
import { KeyCommands, keyCommandsLayer } from "@efftui/keymap/KeyCommands.ts"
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
import { crashedApp, crashedLine, crashedPane } from "@efftui/ui/crashed-pane.ts"
import { headerRows } from "@efftui/ui/layout-budget.ts"
import { reconnectBanner } from "@efftui/ui/reconnect-banner.ts"
import * as Shared from "@efftui/ui/shared.ts"
import { safeText } from "@efftui/ui/text.ts"
import { whichKeyPanel } from "@efftui/ui/which-key.ts"
import { BoxRenderable, CliRenderEvents } from "@opentui/core"
import type { CliRenderer } from "@opentui/core"

import { Header } from "./Header.ts"
import { SessionLink } from "./atoms.ts"
import type { AppServices } from "./runtime.ts"
import { AppState, topMode } from "./state.ts"

/*
 * The app from the header to the status line, as one Effect UI root. Shell.tsx puts it on the screen and
 * draws the overlays above it. Slice 8 of the move to Effect UI makes the overlays components too, and deletes
 * Shell.tsx.
 */

const PanesProps = Schema.Struct({ at: AppState, problem: Schema.Option(Schema.String) })

/** The component that draws the current view. */
const shownPane = ({ surface, views }: AppState) =>
  Match.value(surface).pipe(
    Match.when("clients", () => "clients" as const),
    Match.when("metrics", () => "metrics" as const),
    Match.when("tracer", () => views.tracer),
    Match.whenOr("context", "span-stack", "fibers", "breakpoints", () => "debug" as const),
    Match.exhaustive,
  )

type PanesMessage = typeof PanesMessage.Type

const CrashedReaders = UiSchema.TaggedEnum({ CrashedClients: {}, CrashedDebug: {} })

const PanesMessage = Schema.Union([TracerEvents, WaterfallEvents, ClientsEvents, DebugSectionEvents, CrashedReaders])

/**
 * What more than one part of the screen shows: the server, the clients and the debug session, the span under the
 * Tree's cursor, and the trace the Waterfall has selected. The pane that reads a fact sends it up, and the others get
 * it as props, so they show it in the same frame. `server` and `session` are `None` once their pane crashed: nothing
 * reads them any more.
 */
const PanesModel = Schema.Struct({
  server: Schema.Option(ServerView),
  clients: ClientsView,
  session: Schema.Option(SessionView),
  claims: Schema.Array(ForeignClaim),
  treeSpan: Schema.Option(Schema.String),
  waterfallTrace: Schema.Option(Schema.String),
})

const noClients: ClientsView = { clients: [], active: Option.none() }

const Panes = OpenTui.component({
  name: "Panes",
  props: PanesProps,
  model: PanesModel,
  message: PanesMessage,
  reads: { theme: Shared.Palette, link: SessionLink, whichKey: Shared.WhichKey },
  // Bound children, so a pane keeps its state and its subscriptions while another view shows.
  children: (panes) => {
    const { surface, views, focus } = panes.props.at
    const { server, clients, session, claims, treeSpan, waterfallTrace } = panes.model
    const shown = shownPane(panes.props.at)

    return {
      header: Component.child(Header, { props: { surface, views, server, clients } }),
      clients: Component.child(ClientsPane, {
        props: { focus, active: shown === "clients" },
        onEmit: (event) => event,
        onFailure: (): PanesMessage => CrashedReaders.CrashedClients(),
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
        onFailure: (): PanesMessage => CrashedReaders.CrashedDebug(),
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
  init: () => ({
    server: Option.some(ServerView.cases.Initializing.make({})),
    clients: noClients,
    session: Option.some(sessionView(initialSession)),
    claims: [],
    treeSpan: Option.none(),
    waterfallTrace: Option.none(),
  }),
  update: ($, message) =>
    Match.valueTags(message, {
      SelectedSpan: ({ spanId }) => $.evolve({ treeSpan: spanId }),
      SelectedTrace: ({ rootId }) => $.evolve({ waterfallTrace: rootId }),
      ChangedServer: (change) => $.evolve({ server: Option.some(change.server) }),
      ChangedClients: (change) => $.evolve({ clients: change.view }),
      ChangedSession: (change) => $.evolve({ session: Option.some(change.view), claims: change.claims }),
      CrashedClients: () => $.evolve({ server: Option.none(), clients: noClients }),
      CrashedDebug: () => $.evolve({ session: Option.none(), claims: [] }),
    }),
  view: (h) => {
    const { theme, link, whichKey } = h.reads
    const pane = (crash: AsyncResult.Failure<never, unknown>) => crashedPane({ h, theme, crash })

    const line = (rows: number) => (crash: AsyncResult.Failure<never, unknown>) =>
      crashedLine({ h, theme, crash, rows })

    return h.box
      .style({ width: "100%", height: "100%", flexDirection: "column", backgroundColor: theme.background })
      .children(
        h.children.header({ fallback: line(headerRows) }),
        h.box
          .style({ flexGrow: 1, flexDirection: "row" })
          .children(h.children[shownPane(h.props.at)]({ fallback: pane })),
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
        Match.value(topMode(h.props.at)).pipe(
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

/** Mounts the app for as long as the current scope is open. It is drawn once `attach` gets the shell's box. */
export const mountPanes = Effect.fn("mountPanes")(function* (options: {
  readonly renderer: CliRenderer
  readonly registry: AtomRegistry.AtomRegistry
  readonly services: Context.Context<AppServices>
  readonly shown: AppState
  readonly problem: Option.Option<string>
}) {
  const { renderer, registry, problem } = options
  const container = new BoxRenderable(renderer.root.ctx, { id: "panes", width: "100%", height: "100%" })
  const resize = () => registry.set(Shared.terminalSizeAtom, { columns: renderer.width, rows: renderer.height })
  const propsOf = (at: AppState) => ({ at, problem })

  resize()
  yield* Effect.acquireRelease(
    Effect.sync(() => renderer.on(CliRenderEvents.RESIZE, resize)),
    () => Effect.sync(() => renderer.off(CliRenderEvents.RESIZE, resize)),
  )

  // Built in the app's scope: provided to the mount as layers, they would close as soon as it returned.
  const host = yield* Layer.build(Layer.mergeAll(OpenTuiHost.layerFromRenderer(renderer), keyCommandsLayer))

  const root = yield* Renderer.mount(Panes, propsOf(options.shown), container, {
    head: false,
    fallback: (crash, h) => crashedApp({ h, theme: registry.get(Shared.Palette.atom), crash }),
  }).pipe(
    Effect.provideService(AtomRegistry.AtomRegistry, registry),
    Effect.provideContext(Context.merge(options.services, host)),
  )

  return {
    attach: (slot: BoxRenderable | null) => {
      slot?.add(container)
    },
    show: (shown: AppState) => root.setProps(propsOf(shown)),
    publish: Context.get(host, KeyCommands).publish,
  }
})

export type MountedPanes = Effect.Success<ReturnType<typeof mountPanes>>
