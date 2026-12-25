import type * as Atom from "effect/reactivity/Atom"
import type * as AtomRegistry from "effect/reactivity/AtomRegistry"

import { syncPaneVisibility } from "@efftui/app/atoms.ts"

import { heatmap } from "./views/heatmap/atoms.ts"

export const tracerViewActors: ReadonlyArray<Atom.Atom<unknown>> = [heatmap.actor]

export const syncTracerChannels = (registry: AtomRegistry.AtomRegistry) =>
  syncPaneVisibility(registry, { surface: "tracer", view: "heatmap" }, heatmap.send)
