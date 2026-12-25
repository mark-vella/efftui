import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Match from "effect/Match"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import type * as Atom from "effect/reactivity/Atom"
import * as AtomRegistry from "effect/reactivity/AtomRegistry"
import type { Subscription } from "xstate"

import { forwardValues, viewsAtom } from "@efftui/app/atoms.ts"

import { metricsFactsAtom, metricsSection } from "./atoms.ts"
import type { MetricsFacts } from "./facts.ts"
import { RelayedCommand } from "./machine.ts"
import { metricsCharts } from "./views/charts/atoms.ts"
import { metricsTree } from "./views/tree/atoms.ts"

export const metricsViewActors: ReadonlyArray<Atom.Atom<unknown>> = [metricsTree.actor, metricsCharts.actor]

const decodeRelayed = Function.flow(Schema.decodeUnknownResult(RelayedCommand), Result.getOrThrow)

const factsChanged = (facts: MetricsFacts) => ({ type: "FACTS.CHANGED" as const, facts })

const listening = (subscribe: () => Subscription) =>
  Effect.acquireRelease(Effect.sync(subscribe), (subscription) => Effect.sync(() => subscription.unsubscribe()))

export const syncMetricsChannels = Effect.fn("syncMetricsChannels")(function* (registry: AtomRegistry.AtomRegistry) {
  yield* forwardValues(registry, viewsAtom, metricsSection.send, (views) => ({
    type: "VIEW.SHOWN" as const,
    view: views.metrics,
  }))
  yield* forwardValues(registry, metricsFactsAtom, metricsTree.send, factsChanged)
  yield* forwardValues(registry, metricsFactsAtom, metricsCharts.send, factsChanged)

  const section = yield* AtomRegistry.getResult(registry, metricsSection.actor)
  const tree = yield* AtomRegistry.getResult(registry, metricsTree.actor)
  const charts = yield* AtomRegistry.getResult(registry, metricsCharts.actor)

  yield* listening(() =>
    section.on("VIEW.COMMAND", (event) => {
      const { view, command } = decodeRelayed(event)

      Match.value(view).pipe(
        Match.when("tree", () => registry.set(metricsTree.send, command)),
        Match.when("charts", () => registry.set(metricsCharts.send, command)),
        Match.exhaustive,
      )
    }),
  )
  yield* listening(() => tree.on("REQUEST.READY", (ready) => registry.set(metricsSection.send, ready)))
  yield* listening(() => charts.on("REQUEST.READY", (ready) => registry.set(metricsSection.send, ready)))
})
