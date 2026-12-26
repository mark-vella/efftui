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

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import * as OpenTuiHost from "@effect/ui-opentui/OpenTuiHost"
import { ClientsPane } from "@efftui/clients/views/list/ClientsPane.ts"
import { DebugSection } from "@efftui/debug/wiring.ts"
import { KeyCommands, keyCommandsLayer } from "@efftui/keymap/KeyCommands.ts"
import { MetricsSection } from "@efftui/metrics/wiring.ts"
import { FlamePane } from "@efftui/tracer/views/flame/FlamePane.ts"
import { OperationsPane } from "@efftui/tracer/views/operations/OperationsPane.ts"
import { TracerEvents, TracerPane } from "@efftui/tracer/views/tree/TracerPane.ts"
import { WaterfallEvents, WaterfallPane } from "@efftui/tracer/views/waterfall/WaterfallPane.ts"
import { crashedPane } from "@efftui/ui/crashed-pane.ts"
import * as Shared from "@efftui/ui/shared.ts"
import { BoxRenderable, CliRenderEvents } from "@opentui/core"
import type { CliRenderer } from "@opentui/core"

import { Pane } from "./machine.ts"
import type { AppServices } from "./runtime.ts"
import { SurfaceId } from "./surfaces.ts"
import { CurrentViews } from "./views.ts"

/*
 * The bridge between the React shell and the panes that are Effect UI components: one Effect UI root, drawing into a box
 * that PanesSlot.tsx places in the shell. Slice 8 of the move to Effect UI makes the shell a component and deletes both
 * files.
 */

const PanesProps = Schema.Struct({ surface: SurfaceId, views: CurrentViews, focus: Pane })

const TracerPaneName = Schema.Literals(["tree", "operations", "waterfall", "flame"])

/** The component that draws the current view, or none while a React view does. */
export const shownPane = (shown: Pick<typeof PanesProps.Type, "surface" | "views">) =>
  Match.value(shown.surface).pipe(
    Match.when("clients", () => Option.some("clients" as const)),
    Match.when("metrics", () => Option.some("metrics" as const)),
    Match.when("tracer", () => Option.liftPredicate(shown.views.tracer, Schema.is(TracerPaneName))),
    Match.whenOr("context", "span-stack", "fibers", "breakpoints", () => Option.some("debug" as const)),
    Match.exhaustive,
  )

/** What one pane shows of another: the span under the Tree's cursor, and the trace the Waterfall has selected. */
const PanesModel = Schema.Struct({
  treeSpan: Schema.Option(Schema.String),
  waterfallTrace: Schema.Option(Schema.String),
})

const PanesMessage = Schema.Union([TracerEvents, WaterfallEvents])

const Panes = OpenTui.component({
  name: "Panes",
  props: PanesProps,
  model: PanesModel,
  message: PanesMessage,
  reads: { theme: Shared.Palette },
  // Bound children, so a pane keeps its state and its subscriptions while another view shows.
  children: (panes) => {
    const { surface, focus } = panes.props
    const maybeShown = shownPane(panes.props)

    return {
      clients: Component.child(ClientsPane, { props: { focus, active: Option.contains(maybeShown, "clients") } }),
      tree: Component.child(TracerPane, {
        props: { focus, active: Option.contains(maybeShown, "tree") },
        onEmit: (event) => event,
      }),
      operations: Component.child(OperationsPane, {
        props: { focus, active: Option.contains(maybeShown, "operations") },
      }),
      metrics: Component.child(MetricsSection, {
        props: { view: panes.props.views.metrics, focus, active: Option.contains(maybeShown, "metrics") },
      }),
      debug: Component.child(DebugSection, { props: { surface, focus } }),
      waterfall: Component.child(WaterfallPane, {
        props: { focus, active: Option.contains(maybeShown, "waterfall"), treeSpan: panes.model.treeSpan },
        onEmit: (event) => event,
      }),
      flame: Component.child(FlamePane, {
        props: { focus, active: Option.contains(maybeShown, "flame"), waterfallTrace: panes.model.waterfallTrace },
      }),
    }
  },
}).make({
  init: () => ({ treeSpan: Option.none(), waterfallTrace: Option.none() }),
  update: ($, message) =>
    Match.valueTags(message, {
      SelectedSpan: ({ spanId }) => $.evolve({ treeSpan: spanId }),
      SelectedTrace: ({ rootId }) => $.evolve({ waterfallTrace: rootId }),
    }),
  view: (h) => {
    const fallback = (crash: AsyncResult.Failure<never, unknown>) => crashedPane({ h, theme: h.reads.theme, crash })

    return h.box.style({ flexGrow: 1, flexDirection: "row" }).children(
      Option.match(shownPane(h.props), {
        onNone: () => null,
        onSome: (name) => h.children[name]({ fallback }),
      }),
    )
  },
})

/** Mounts the panes for as long as the current scope is open. They are drawn once `attach` gets the shell's box. */
export const mountPanes = Effect.fn("mountPanes")(function* (options: {
  readonly renderer: CliRenderer
  readonly registry: AtomRegistry.AtomRegistry
  readonly services: Context.Context<AppServices>
  readonly shown: typeof PanesProps.Type
}) {
  const { renderer, registry } = options
  const container = new BoxRenderable(renderer.root.ctx, { id: "panes", flexGrow: 1, flexDirection: "row" })
  const resize = () => registry.set(Shared.terminalSizeAtom, { columns: renderer.width, rows: renderer.height })

  resize()
  yield* Effect.acquireRelease(
    Effect.sync(() => renderer.on(CliRenderEvents.RESIZE, resize)),
    () => Effect.sync(() => renderer.off(CliRenderEvents.RESIZE, resize)),
  )

  // Built in the app's scope: provided to the mount as layers, they would close as soon as it returned.
  const host = yield* Layer.build(Layer.mergeAll(OpenTuiHost.layerFromRenderer(renderer), keyCommandsLayer))

  const root = yield* Renderer.mount(Panes, options.shown, container, { head: false }).pipe(
    Effect.provideService(AtomRegistry.AtomRegistry, registry),
    Effect.provideContext(Context.merge(options.services, host)),
  )

  return {
    attach: (slot: BoxRenderable | null) => {
      slot?.add(container)
    },
    show: root.setProps,
    publish: Context.get(host, KeyCommands).publish,
  }
})

export type MountedPanes = Effect.Success<ReturnType<typeof mountPanes>>
