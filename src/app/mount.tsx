import type * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import type * as Scope from "effect/Scope"
import * as AtomRegistry from "effect/reactivity/AtomRegistry"
import { createRef } from "react"

import { RegistryContext, scheduleTask } from "@effect/atom-react"
import { commands } from "@efftui/commands/atoms.ts"
import { appLifetimeDebugActors, syncDebugFacts } from "@efftui/debug/wiring.ts"
import { commandKeys, commandKeysAtom } from "@efftui/keymap/command-keys.ts"
import { resolveKeybinds } from "@efftui/keymap/keybind.ts"
import { registerAppKeymap } from "@efftui/keymap/register.ts"
import { metricsSection } from "@efftui/metrics/atoms.ts"
import { metricsCharts } from "@efftui/metrics/views/charts/atoms.ts"
import { metricsTree } from "@efftui/metrics/views/tree/atoms.ts"
import { metricsViewActors, syncMetricsChannels } from "@efftui/metrics/wiring.ts"
import { omarchyAtom, themes } from "@efftui/theme/atoms.ts"
import { flame } from "@efftui/tracer/views/flame/atoms.ts"
import { heatmap } from "@efftui/tracer/views/heatmap/atoms.ts"
import { operations } from "@efftui/tracer/views/operations/atoms.ts"
import { tracer } from "@efftui/tracer/views/tree/atoms.ts"
import { timeline } from "@efftui/tracer/views/waterfall/atoms.ts"
import { syncTracerChannels, tracerViewActors } from "@efftui/tracer/wiring.ts"
import type { CliRenderer, ScrollBoxRenderable } from "@opentui/core"
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"
import { KeymapProvider } from "@opentui/keymap/react"
import { createRoot } from "@opentui/react"
import { waitFor } from "@xstate/effect"

import { Shell } from "./Shell.tsx"
import { appActor, appConfigAtom } from "./atoms.ts"
import { mountPanes } from "./panes.ts"
import { runAppOn } from "./runtime.ts"
import type { AppLayer } from "./runtime.ts"

const mountOn = Effect.fn("mountApp")(function* (
  renderer: CliRenderer,
  services: Context.Context<Layer.Success<AppLayer>>,
) {
  const registry = yield* Effect.acquireRelease(
    Effect.sync(() =>
      AtomRegistry.make({
        scheduleTask,
        defaultIdleTTL: 400,
        initialValues: [services.pipe(Layer.succeedContext, runAppOn)],
      }),
    ),
    (created) => Effect.sync(() => created.dispose()),
  )

  yield* AtomRegistry.mount(registry, appActor)
  yield* AtomRegistry.mount(registry, themes.actor)
  yield* AtomRegistry.mount(registry, omarchyAtom)
  yield* AtomRegistry.mount(registry, tracer.actor)
  yield* AtomRegistry.mount(registry, metricsSection.actor)
  yield* Effect.forEach(metricsViewActors, (actor) => AtomRegistry.mount(registry, actor), {
    concurrency: 1,
    discard: true,
  })
  yield* AtomRegistry.mount(registry, commands.actor)
  yield* Effect.forEach(appLifetimeDebugActors, (actor) => AtomRegistry.mount(registry, actor), {
    concurrency: 1,
    discard: true,
  })
  yield* Effect.forEach(tracerViewActors, (actor) => AtomRegistry.mount(registry, actor), {
    concurrency: 1,
    discard: true,
  })

  const actor = yield* AtomRegistry.getResult(registry, appActor)
  const themeActor = yield* AtomRegistry.getResult(registry, themes.actor)

  yield* waitFor(themeActor, (snapshot) => snapshot.matches("ready"))
  yield* AtomRegistry.getResult(registry, omarchyAtom).pipe(Effect.orDie)

  yield* AtomRegistry.getResult(registry, tracer.actor)
  yield* AtomRegistry.getResult(registry, timeline.actor)
  yield* AtomRegistry.getResult(registry, operations.actor)
  yield* AtomRegistry.getResult(registry, heatmap.actor)
  yield* AtomRegistry.getResult(registry, flame.actor)
  yield* AtomRegistry.getResult(registry, metricsSection.actor)
  yield* AtomRegistry.getResult(registry, metricsTree.actor)
  yield* AtomRegistry.getResult(registry, metricsCharts.actor)
  yield* syncTracerChannels(registry)
  yield* syncMetricsChannels(registry)
  yield* syncDebugFacts(registry)

  const config = yield* AtomRegistry.getResult(registry, appConfigAtom)
  const keybinds = resolveKeybinds(config.settings.keybinds)
  const keymap = createDefaultOpenTuiKeymap(renderer)
  const helpScroll = createRef<ScrollBoxRenderable>()

  const panes = yield* mountPanes({ renderer, registry, services, shown: actor.getSnapshot().context })

  yield* Effect.acquireRelease(
    Effect.sync(() => registerAppKeymap({ keymap, keybinds, registry, appActor: actor, helpScroll, panes })),
    (unregister) => Effect.sync(unregister),
  )

  registry.set(commandKeysAtom, commandKeys(keymap))

  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const root = createRoot(renderer)

      root.render(
        <RegistryContext.Provider value={registry}>
          <KeymapProvider keymap={keymap}>
            <Shell helpScroll={helpScroll} attachPanes={panes.attach} />
          </KeymapProvider>
        </RegistryContext.Provider>,
      )

      return root
    }),
    (root) => Effect.sync(() => root.unmount()),
  )

  return actor
})

type MountedActor = Effect.Success<ReturnType<typeof mountOn>>

export const mountApp: {
  <E>(
    layer: Layer.Layer<Layer.Success<AppLayer>, E>,
  ): (renderer: CliRenderer) => Effect.Effect<MountedActor, E, Scope.Scope>
  <E>(
    renderer: CliRenderer,
    layer: Layer.Layer<Layer.Success<AppLayer>, E>,
  ): Effect.Effect<MountedActor, E, Scope.Scope>
} = Function.dual(2, <E,>(renderer: CliRenderer, layer: Layer.Layer<Layer.Success<AppLayer>, E>) =>
  Layer.build(layer).pipe(Effect.flatMap((services) => mountOn(renderer, services))),
)
