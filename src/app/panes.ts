import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as AtomRegistry from "effect/reactivity/AtomRegistry"
import * as Component from "effect/ui/Component"
import * as Renderer from "effect/ui/Renderer"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import * as OpenTuiHost from "@effect/ui-opentui/OpenTuiHost"
import { ClientsPane } from "@efftui/clients/views/list/ClientsPane.ts"
import { KeyCommands, keyCommandsLayer } from "@efftui/keymap/KeyCommands.ts"
import { MetricsSection } from "@efftui/metrics/wiring.ts"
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

const Panes = OpenTui.component({
  name: "Panes",
  props: PanesProps,
  model: Schema.Null,
  message: Schema.Never,
  reads: { theme: Shared.Palette },
  // Bound children, so a pane keeps its state and its subscriptions while another surface shows.
  children: (panes) => ({
    clients: Component.child(ClientsPane, {
      props: { focus: panes.props.focus, active: panes.props.surface === "clients" },
    }),
    metrics: Component.child(MetricsSection, {
      props: {
        view: panes.props.views.metrics,
        focus: panes.props.focus,
        active: panes.props.surface === "metrics",
      },
    }),
  }),
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    h.box
      .style({ flexGrow: 1, flexDirection: "row" })
      .children(
        h.props.surface === "clients" &&
          h.children.clients({ fallback: (crash) => crashedPane({ h, theme: h.reads.theme, crash }) }),
        h.props.surface === "metrics" &&
          h.children.metrics({ fallback: (crash) => crashedPane({ h, theme: h.reads.theme, crash }) }),
      ),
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
