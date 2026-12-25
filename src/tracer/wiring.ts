import * as Effect from "effect/Effect"
import type * as Atom from "effect/reactivity/Atom"
import type * as AtomRegistry from "effect/reactivity/AtomRegistry"

import { forwardValues, syncPaneVisibility } from "@efftui/app/atoms.ts"

import { flame } from "./views/flame/atoms.ts"
import { heatmap } from "./views/heatmap/atoms.ts"
import { TracerEvents } from "./views/tree/TracerPane.ts"
import { timeline } from "./views/waterfall/atoms.ts"
import { selectedTraceRoot } from "./views/waterfall/machine.ts"

const waterfallTraceAtom = timeline.select((snapshot) => selectedTraceRoot(snapshot.context))

export const tracerViewActors: ReadonlyArray<Atom.Atom<unknown>> = [timeline.actor, heatmap.actor, flame.actor]

/** Tells the Waterfall which span the Tree has under its cursor, inside the key press that moved it. */
export const forwardSelectedSpan = (registry: AtomRegistry.AtomRegistry) =>
  TracerEvents.match({
    SelectedSpan: (selected) => registry.set(timeline.send, { type: "TREE.SPAN_SELECTED", spanId: selected.spanId }),
  })

export const syncTracerChannels = (registry: AtomRegistry.AtomRegistry) =>
  Effect.all(
    [
      syncPaneVisibility(registry, { surface: "tracer", view: "waterfall" }, timeline.send),
      syncPaneVisibility(registry, { surface: "tracer", view: "heatmap" }, heatmap.send),
      syncPaneVisibility(registry, { surface: "tracer", view: "flame" }, flame.send),
      forwardValues(registry, waterfallTraceAtom, flame.send, (maybeRootId) => ({
        type: "WATERFALL.TRACE_SELECTED" as const,
        rootId: maybeRootId,
      })),
    ],
    { concurrency: 1, discard: true },
  )
