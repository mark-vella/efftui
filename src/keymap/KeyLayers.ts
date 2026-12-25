import * as Effect from "effect/Effect"
import * as Record from "effect/Record"
import * as Command from "effect/ui/Command"

import { AppState, topMode } from "@efftui/app/state.ts"
import type { Mode, Pane } from "@efftui/app/state.ts"
import type { SurfaceId } from "@efftui/app/surfaces.ts"
import { switchesViews } from "@efftui/app/views.ts"
import type { ViewId } from "@efftui/app/views.ts"
import type { CliRenderer, KeyEvent, Renderable } from "@opentui/core"
import type { Keymap } from "@opentui/keymap"

import { sectionLayers, surfaceLayers } from "./keybind.ts"
import type { LayerName } from "./keybind.ts"

export type AppKeymap = Keymap<Renderable, KeyEvent>

const dataKeys = {
  focus: "efftui.focus",
  mode: "efftui.mode",
  surface: "efftui.surface",
  view: "efftui.view",
  switchesViews: "efftui.switches-views",
} as const

/** Where the user has to be for each layer of the keymap to be on. */
export const layerConditions = {
  global: {},
  base: { mode: "base" },
  views: { mode: "base", switchesViews: true },
  details: { mode: "base", focus: "details" },
  ...Record.map(surfaceLayers, (shown) => ({ mode: "base" as const, focus: "main" as const, ...shown })),
  ...Record.map(sectionLayers, (section) => ({ mode: "base" as const, ...section })),
  help: { mode: "help" },
  attach: { mode: "attach" },
  themes: { mode: "themes" },
} satisfies Record<
  LayerName,
  {
    readonly mode?: Mode
    readonly focus?: Pane
    readonly surface?: SurfaceId
    readonly view?: ViewId
    readonly switchesViews?: boolean
  }
>

/** Lets `keymap` turn its layers on and off by `layerConditions`. */
export const registerLayerConditions = (keymap: AppKeymap) =>
  keymap.registerLayerFields({
    focus: (pane, context) => context.require(dataKeys.focus, pane),
    mode: (mode, context) => context.require(dataKeys.mode, mode),
    surface: (surface, context) => context.require(dataKeys.surface, surface),
    view: (view, context) => context.require(dataKeys.view, view),
    switchesViews: (switches, context) => context.require(dataKeys.switchesViews, switches),
  })

/**
 * Tells the keymap where the user is, which decides the layers that are on. It ends inside the update that issues it, so
 * the next key of the same terminal read already finds the new layers.
 */
export class SwitchKeyLayers extends Command.Service<SwitchKeyLayers>()("keymap/SwitchKeyLayers", {
  args: { at: AppState },
}) {}

export const switchKeyLayersLayer = (screen: { readonly keymap: AppKeymap; readonly renderer: CliRenderer }) =>
  SwitchKeyLayers.toLayer((args) =>
    Effect.sync(() => {
      if (screen.renderer.isDestroyed) {
        return
      }

      const { keymap } = screen
      const { at } = args

      keymap.setData(dataKeys.focus, at.focus)
      keymap.setData(dataKeys.mode, topMode(at))
      keymap.setData(dataKeys.surface, at.surface)
      keymap.setData(dataKeys.view, at.views[at.surface])
      keymap.setData(dataKeys.switchesViews, switchesViews(at.surface))
    }),
  )
