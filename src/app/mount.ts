import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import type * as Scope from "effect/Scope"
import * as AtomRegistry from "effect/reactivity/AtomRegistry"
import * as Renderer from "effect/ui/Renderer"

import * as OpenTuiHost from "@effect/ui-opentui/OpenTuiHost"
import { AppConfig } from "@efftui/config/AppConfig.ts"
import { KeyCommands, keyCommandsLayer } from "@efftui/keymap/KeyCommands.ts"
import { SwitchKeyLayers, switchKeyLayersLayer } from "@efftui/keymap/KeyLayers.ts"
import { commandKeys, commandKeysAtom } from "@efftui/keymap/command-keys.ts"
import { CommandMap, resolveKeybinds } from "@efftui/keymap/keybind.ts"
import type { CommandId } from "@efftui/keymap/keybind.ts"
import { helpSections, helpSectionsAtom, syncWhichKey } from "@efftui/keymap/menus.ts"
import { registerAppKeymap } from "@efftui/keymap/register.ts"
import { syncStatusKeys } from "@efftui/keymap/status-keys.ts"
import { ThemeState } from "@efftui/theme/ThemeState.ts"
import { omarchyAtom, themeAtom, themeChoiceAtom } from "@efftui/theme/atoms.ts"
import { choiceOf } from "@efftui/theme/picker.ts"
import { crashedApp } from "@efftui/ui/crashed-pane.ts"
import * as Shared from "@efftui/ui/shared.ts"
import { CliRenderEvents } from "@opentui/core"
import type { CliRenderer } from "@opentui/core"
import { createDefaultOpenTuiKeymap } from "@opentui/keymap/opentui"

import { Shell } from "./Shell.ts"
import { runAppOn } from "./runtime.ts"
import type { AppLayer, AppServices } from "./runtime.ts"
import { initialState } from "./state.ts"

/** The app on the screen. `quit` completes when the user asks to leave it. */
export type MountedApp = { readonly quit: Deferred.Deferred<void> }

const registryOn = (services: AppLayer) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      AtomRegistry.make({
        defaultIdleTTL: 400,
        initialValues: [runAppOn(services)],
      }),
    ),
    (created) => Effect.sync(() => created.dispose()),
  )

const syncTerminalSize = Effect.fnUntraced(function* (registry: AtomRegistry.AtomRegistry, renderer: CliRenderer) {
  const resize = () => registry.set(Shared.terminalSizeAtom, { columns: renderer.width, rows: renderer.height })

  resize()
  yield* Effect.acquireRelease(
    Effect.sync(() => renderer.on(CliRenderEvents.RESIZE, resize)),
    () => Effect.sync(() => renderer.off(CliRenderEvents.RESIZE, resize)),
  )
})

const mountOn = Effect.fn("mountApp")(function* (renderer: CliRenderer) {
  const services = yield* Effect.context<AppServices>()
  const registry = yield* services.pipe(Layer.succeedContext, registryOn)
  const { settings, problem } = yield* AppConfig
  const { initial: savedTheme } = yield* ThemeState

  registry.set(themeChoiceAtom, choiceOf(savedTheme))
  yield* AtomRegistry.mount(registry, omarchyAtom)
  yield* AtomRegistry.getResult(registry, omarchyAtom).pipe(Effect.orDie)
  yield* syncTerminalSize(registry, renderer)

  const keymap = createDefaultOpenTuiKeymap(renderer)

  // Built in the app's scope: provided to the mount as layers, they would close as soon as it returned.
  const host = yield* Layer.build(
    Layer.mergeAll(
      OpenTuiHost.layerFromRenderer(renderer),
      keyCommandsLayer,
      switchKeyLayersLayer({ keymap, renderer }),
    ),
  )

  const { publish } = Context.get(host, KeyCommands)
  const quit = yield* Deferred.make<void>()

  // Quitting does not go through the shell, so it works after the shell crashed.
  const run = (command: CommandId) => {
    if (command === CommandMap.app_quit || command === CommandMap.app_exit) {
      Deferred.doneUnsafe(quit, Effect.void)
    } else {
      publish(command)
    }
  }

  yield* Effect.acquireRelease(
    Effect.sync(() => registerAppKeymap({ keymap, keybinds: resolveKeybinds(settings.keybinds), publish: run })),
    (unregister) => Effect.sync(unregister),
  )

  registry.set(commandKeysAtom, commandKeys(keymap))
  registry.set(helpSectionsAtom, helpSections(keymap))
  yield* syncStatusKeys(registry, keymap)
  yield* syncWhichKey(registry, keymap)

  // Before the shell draws, so that the keys that quit work also when its first frame crashes.
  yield* Context.get(host, SwitchKeyLayers)({ at: initialState })

  yield* Renderer.mount(Shell, { problem: Option.map(problem, ({ message }) => message) }, renderer.root, {
    head: false,
    fallback: (crash, h) => crashedApp({ h, theme: registry.get(themeAtom), crash }),
  }).pipe(Effect.provideService(AtomRegistry.AtomRegistry, registry), Effect.provideContext(host))

  return { quit } satisfies MountedApp
})

/** Shows the app in `renderer`, on the services of `layer`, for as long as the current scope is open. */
export const mountApp: {
  <E>(
    layer: Layer.Layer<Layer.Success<AppLayer>, E>,
  ): (renderer: CliRenderer) => Effect.Effect<MountedApp, E, Scope.Scope>
  <E>(renderer: CliRenderer, layer: Layer.Layer<Layer.Success<AppLayer>, E>): Effect.Effect<MountedApp, E, Scope.Scope>
} = Function.dual(2, <E>(renderer: CliRenderer, layer: Layer.Layer<Layer.Success<AppLayer>, E>) =>
  Layer.build(layer).pipe(Effect.flatMap((services) => mountOn(renderer).pipe(Effect.provideContext(services)))),
)
