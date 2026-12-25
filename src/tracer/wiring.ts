import * as Effect from "effect/Effect"
import type * as Atom from "effect/reactivity/Atom"
import type * as AtomRegistry from "effect/reactivity/AtomRegistry"

import { forwardValues, syncPaneVisibility } from "@efftui/app/atoms.ts"

import { flame } from "./views/flame/atoms.ts"
import { heatmap } from "./views/heatmap/atoms.ts"
import { operations } from "./views/operations/atoms.ts"
import { tracer } from "./views/tree/atoms.ts"
import { selectedSpanId } from "./views/tree/machine.ts"
import { timeline } from "./views/waterfall/atoms.ts"
import { selectedTraceRoot } from "./views/waterfall/machine.ts"

const selectedSpanAtom = tracer.select((snapshot) => selectedSpanId(snapshot.context))

const waterfallTraceAtom = timeline.select((snapshot) => selectedTraceRoot(snapshot.context))

export const tracerViewActors: ReadonlyArray<Atom.Atom<unknown>> = [
  timeline.actor,
  operations.actor,
  heatmap.actor,
  flame.actor,
]

export const syncTracerChannels = (registry: AtomRegistry.AtomRegistry) =>
  Effect.all(
    [
      syncPaneVisibility(registry, { surface: "tracer", view: "tree" }, tracer.send),
      forwardValues(registry, selectedSpanAtom, timeline.send, (maybeSpanId) => ({
        type: "TREE.SPAN_SELECTED" as const,
        spanId: maybeSpanId,
      })),
      syncPaneVisibility(registry, { surface: "tracer", view: "waterfall" }, timeline.send),
      syncPaneVisibility(registry, { surface: "tracer", view: "operations" }, operations.send),
      syncPaneVisibility(registry, { surface: "tracer", view: "heatmap" }, heatmap.send),
      syncPaneVisibility(registry, { surface: "tracer", view: "flame" }, flame.send),
      forwardValues(registry, waterfallTraceAtom, flame.send, (maybeRootId) => ({
        type: "WATERFALL.TRACE_SELECTED" as const,
        rootId: maybeRootId,
      })),
    ],
    { concurrency: 1, discard: true },
  )
