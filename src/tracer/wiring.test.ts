import { describe, expect } from "bun:test"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as AtomRegistry from "effect/reactivity/AtomRegistry"

import { appActor, surfaceAtom } from "@efftui/app/atoms.ts"
import { runAppOn } from "@efftui/app/runtime.ts"
import { appLayerOn } from "@efftui/testing/app-layer.ts"
import { it } from "@efftui/testing/effect-test.ts"
import { waitFor } from "@xstate/effect"

import { SpanStore } from "./SpanStore.ts"
import { span, succeededBetween, reported } from "./fixtures.ts"
import { heatmap } from "./views/heatmap/atoms.ts"
import { syncTracerChannels } from "./wiring.ts"

const withOneTrace = Layer.effectDiscard(
  SpanStore.use((store) =>
    store.ingest(reported(span({ spanId: "request", name: "request", status: succeededBetween("1000", "9000") }))),
  ),
).pipe(Layer.provideMerge(appLayerOn(0)))

const startedActors = Effect.gen(function* () {
  const registry = yield* Effect.acquireRelease(
    Effect.sync(() => AtomRegistry.make({ initialValues: [runAppOn(withOneTrace)] })),
    (created) => Effect.sync(() => created.dispose()),
  )

  yield* AtomRegistry.mount(registry, appActor)
  yield* AtomRegistry.mount(registry, heatmap.actor)

  const app = yield* AtomRegistry.getResult(registry, appActor)
  const actor = yield* AtomRegistry.getResult(registry, heatmap.actor)

  yield* waitFor(app, (snapshot) => snapshot.matches("running"))

  return { registry, app, actor }
})

describe("syncTracerChannels: the Heatmap's pane visibility", () => {
  it.live(
    "the heatmap stays hidden while the waterfall shows, takes the store's tree once its view shows, and hides again",
    () =>
      Effect.gen(function* () {
        const { registry, app, actor } = yield* startedActors

        yield* syncTracerChannels(registry)
        app.send({ type: "VIEW.SHOW", surface: "tracer", view: "waterfall" })
        yield* waitFor(app, ({ context }) => context.views.tracer === "waterfall")
        actor.send({ type: "VIEWPORT.RESIZED", columns: 33, rows: 9 })

        const onWaterfall = yield* waitFor(actor, ({ context }) => context.body.columns === 33)

        app.send({ type: "VIEW.SHOW", surface: "tracer", view: "heatmap" })

        const onHeatmap = yield* waitFor(actor, ({ context }) => context.tree.roots.length === 1, {
          timeout: "3 seconds",
        })

        app.send({ type: "SURFACE.PREV" })

        const onClients = yield* waitFor(actor, (snapshot) => snapshot.matches("hidden"), { timeout: "3 seconds" })

        expect([onWaterfall.value, onHeatmap.value, onClients.value]).toEqual(["hidden", "shown", "hidden"])
      }),
  )

  it.live("the heatmap stays hidden on its view once the scope that tied it to the view closes", () =>
    Effect.gen(function* () {
      const { registry, app, actor } = yield* startedActors

      yield* Effect.scoped(syncTracerChannels(registry))

      app.send({ type: "VIEW.SHOW", surface: "tracer", view: "heatmap" })
      yield* waitFor(app, ({ context }) => context.views.tracer === "heatmap")

      const surface = yield* AtomRegistry.getResult(registry, surfaceAtom)

      registry.set(heatmap.send, { type: "VIEWPORT.RESIZED", columns: 57, rows: 20 })

      const afterSurfaceChange = yield* waitFor(actor, ({ context }) => context.body.columns === 57)

      expect([surface, afterSurfaceChange.value]).toEqual(["tracer", "hidden"])
    }),
  )
})
