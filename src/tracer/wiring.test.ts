import { describe, expect } from "bun:test"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as MutableRef from "effect/MutableRef"
import * as Option from "effect/Option"
import * as AtomRegistry from "effect/reactivity/AtomRegistry"

import { appActor, surfaceAtom } from "@efftui/app/atoms.ts"
import { runAppOn } from "@efftui/app/runtime.ts"
import { appLayerOn } from "@efftui/testing/app-layer.ts"
import { it } from "@efftui/testing/effect-test.ts"
import { waitFor } from "@xstate/effect"

import { SpanStore } from "./SpanStore.ts"
import { span, succeededBetween, reported } from "./fixtures.ts"
import { flame } from "./views/flame/atoms.ts"
import { operations } from "./views/operations/atoms.ts"
import { timeline } from "./views/waterfall/atoms.ts"
import { syncTracerChannels } from "./wiring.ts"

const withOneTrace = Layer.effectDiscard(
  SpanStore.use((store) =>
    store.ingest(reported(span({ spanId: "request", name: "request", status: succeededBetween("1000", "9000") }))),
  ),
).pipe(Layer.provideMerge(appLayerOn(0)))

const registryWithOneTrace = Effect.acquireRelease(
  Effect.sync(() => AtomRegistry.make({ initialValues: [runAppOn(withOneTrace)] })),
  (registry) => Effect.sync(() => registry.dispose()),
)

describe("syncTracerChannels: the Waterfall's pane visibility", () => {
  it.live(
    "the timeline keeps the store's tree unframed on the Clients surface and frames it once the Waterfall shows",
    () =>
      Effect.gen(function* () {
        const registry = yield* registryWithOneTrace

        yield* AtomRegistry.mount(registry, appActor)
        yield* AtomRegistry.mount(registry, timeline.actor)

        const app = yield* AtomRegistry.getResult(registry, appActor)
        const actor = yield* AtomRegistry.getResult(registry, timeline.actor)

        yield* syncTracerChannels(registry)

        registry.set(timeline.send, { type: "VIEWPORT.RESIZED", columns: 57, rows: 20 })

        const onClients = yield* waitFor(
          actor,
          ({ context }) => context.tree.roots.length === 1 && context.body.columns === 57,
        )

        app.send({ type: "VIEW.SHOW", surface: "tracer", view: "waterfall" })

        const onWaterfall = yield* waitFor(actor, (snapshot) => Option.isSome(snapshot.context.framing), {
          timeout: "3 seconds",
        })

        expect(Option.isNone(onClients.context.framing)).toBe(true)
        expect(Option.map(onWaterfall.context.framing, ({ window }) => [window.start, window.end])).toEqual(
          Option.some([1000n, 9000n]),
        )
      }),
  )

  it.live("the timeline stays hidden on the Waterfall once the scope that tied it to its view closes", () =>
    Effect.gen(function* () {
      const registry = yield* registryWithOneTrace

      yield* AtomRegistry.mount(registry, appActor)
      yield* AtomRegistry.mount(registry, timeline.actor)

      const app = yield* AtomRegistry.getResult(registry, appActor)
      const actor = yield* AtomRegistry.getResult(registry, timeline.actor)

      yield* Effect.scoped(syncTracerChannels(registry))

      app.send({ type: "VIEW.SHOW", surface: "tracer", view: "waterfall" })
      yield* waitFor(app, ({ context }) => context.views.tracer === "waterfall")

      const surface = yield* AtomRegistry.getResult(registry, surfaceAtom)

      registry.set(timeline.send, { type: "VIEWPORT.RESIZED", columns: 57, rows: 20 })

      const afterSurfaceChange = yield* waitFor(actor, ({ context }) => context.body.columns === 57)

      expect([surface, afterSurfaceChange.value]).toEqual(["tracer", "hidden"])
    }),
  )
})

describe("syncTracerChannels: the Operations pane visibility", () => {
  it.live(
    "the Operations view stays hidden with the store's tree while the Tracer shows its tree, and shows once v picks it",
    () =>
      Effect.gen(function* () {
        const registry = yield* registryWithOneTrace

        yield* AtomRegistry.mount(registry, appActor)
        yield* AtomRegistry.mount(registry, operations.actor)

        const app = yield* AtomRegistry.getResult(registry, appActor)
        const actor = yield* AtomRegistry.getResult(registry, operations.actor)

        yield* waitFor(app, (snapshot) => snapshot.matches("running"))
        yield* syncTracerChannels(registry)

        app.send({ type: "SURFACE.SELECT", surface: "tracer" })

        yield* waitFor(app, ({ context }) => context.surface === "tracer")
        actor.send({ type: "VIEWPORT.RESIZED", columns: 33, rows: 9 })

        const onTree = yield* waitFor(
          actor,
          ({ context }) => context.tree.roots.length === 1 && context.body.columns === 33,
        )

        app.send({ type: "VIEW.NEXT" })

        const onOperations = yield* waitFor(actor, (snapshot) => snapshot.matches("shown"), { timeout: "3 seconds" })

        app.send({ type: "SURFACE.NEXT" })

        const onMetrics = yield* waitFor(actor, (snapshot) => snapshot.matches("hidden"), { timeout: "3 seconds" })

        expect([onTree.value, onOperations.value, onMetrics.value]).toEqual(["hidden", "shown", "hidden"])
      }),
  )
})

describe("syncTracerChannels: the Flame's pane visibility", () => {
  it.live(
    "the flame view stays hidden with the store's tree while the waterfall shows, and shows once v picks it",
    () =>
      Effect.gen(function* () {
        const registry = yield* registryWithOneTrace

        yield* AtomRegistry.mount(registry, appActor)
        yield* AtomRegistry.mount(registry, flame.actor)

        const app = yield* AtomRegistry.getResult(registry, appActor)
        const actor = yield* AtomRegistry.getResult(registry, flame.actor)

        yield* waitFor(app, (snapshot) => snapshot.matches("running"))
        yield* syncTracerChannels(registry)

        app.send({ type: "VIEW.SHOW", surface: "tracer", view: "waterfall" })

        yield* waitFor(app, ({ context }) => context.views.tracer === "waterfall")
        actor.send({ type: "VIEWPORT.RESIZED", columns: 33, rows: 9 })

        const onWaterfall = yield* waitFor(
          actor,
          ({ context }) => context.tree.roots.length === 1 && context.body.columns === 33,
        )

        app.send({ type: "VIEW.NEXT" })

        const onFlame = yield* waitFor(actor, (snapshot) => snapshot.matches("shown"), { timeout: "3 seconds" })

        app.send({ type: "SURFACE.PREV" })

        const onClients = yield* waitFor(actor, (snapshot) => snapshot.matches("hidden"), {
          timeout: "3 seconds",
        })

        expect([onWaterfall.value, onFlame.value, onClients.value]).toEqual(["hidden", { shown: "still" }, "hidden"])
      }),
  )
})

describe("syncTracerChannels: the Waterfall's trace", () => {
  it.live(
    "the flame view hears the waterfall's trace when it changes, and is not told it again while the waterfall changes otherwise",
    () =>
      Effect.gen(function* () {
        const registry = yield* registryWithOneTrace

        yield* AtomRegistry.mount(registry, timeline.actor)
        yield* AtomRegistry.mount(registry, flame.actor)

        const waterfall = yield* AtomRegistry.getResult(registry, timeline.actor)
        const actor = yield* AtomRegistry.getResult(registry, flame.actor)

        yield* waitFor(waterfall, ({ context }) => context.tree.roots.length === 1)
        yield* waitFor(actor, ({ context }) => context.tree.roots.length === 1)
        yield* syncTracerChannels(registry)

        waterfall.send({ type: "CURSOR.NEXT" })

        const onRequest = yield* waitFor(actor, ({ context }) => Option.isSome(context.waterfallTrace))
        const retold = MutableRef.make(0)

        actor.subscribe({
          next: ({ context }) => {
            if (context.waterfallTrace !== onRequest.context.waterfallTrace) {
              MutableRef.increment(retold)
            }
          },
        })
        waterfall.send({ type: "VIEWPORT.RESIZED", columns: 80, rows: 20 })
        waterfall.send({ type: "VIEWPORT.RESIZED", columns: 100, rows: 30 })
        yield* waitFor(waterfall, ({ context }) => context.body.columns === 100)
        actor.send({ type: "VIEWPORT.RESIZED", columns: 60, rows: 10 })
        yield* waitFor(actor, ({ context }) => context.body.columns === 60)

        expect([onRequest.context.waterfallTrace, MutableRef.get(retold)]).toEqual([Option.some("request"), 0])
      }),
  )
})
