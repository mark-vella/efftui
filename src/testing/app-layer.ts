import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"

import * as AppRuntime from "@efftui/app/runtime.ts"
import { AppConfig, Settings } from "@efftui/config/AppConfig.ts"
import type { SessionConfig } from "@efftui/config/SessionConfig.ts"
import { terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import type { Terminal } from "@efftui/terminal/Terminal.ts"

const decodeSettings = Schema.decodeEffect(Settings)

/** `file` decoded as if it were the config file, with no problem. */
export const appConfigTestLayer = (file: typeof Settings.Encoded = {}) =>
  Layer.effect(
    AppConfig,
    decodeSettings(file).pipe(
      Effect.map((settings) => AppConfig.of({ settings, problem: Option.none() })),
      Effect.orDie,
    ),
  )

const recordingTerminal = () => terminalRecordingLayer(Ref.makeUnsafe<ReadonlyArray<string>>([]))

const testServicesConfiguredBy = <A, E>(options: {
  readonly services: Layer.Layer<A, E, Layer.Services<typeof AppRuntime.appServices> | SessionConfig>
  readonly config: Layer.Layer<AppConfig>
  readonly terminal: Layer.Layer<Terminal>
}) =>
  AppRuntime.servicesConfiguredBy(options).pipe(
    Layer.provideMerge(Logger.layer([Logger.tracerLogger])),
    Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromUnknown({}))),
  )

type Configuration = [config: Layer.Layer<AppConfig>, terminal?: Layer.Layer<Terminal>]

/**
 * The app's services configured by `config` and drawing on `terminal`, for tests: logs stay off the terminal and out
 * of the state file, and no environment variable is read, so no editor, state directory or Omarchy theme of the machine
 * running the tests is used. The default terminal records copied text rather than writing it.
 */
export const appLayerWith = (
  ...[config, terminal = recordingTerminal()]: Configuration
): Layer.Layer<AppRuntime.AppServices> =>
  testServicesConfiguredBy({ services: AppRuntime.appServices, config, terminal })

/** `appLayerWith`, with the collection services `remote` reads from a session in another process. */
export const remoteAppLayerWith = <A extends AppRuntime.RemoteServices, E>(
  ...[remote, config, terminal = recordingTerminal()]: [remote: Layer.Layer<A, E>, ...Configuration]
): Layer.Layer<A | Exclude<AppRuntime.AppServices, AppRuntime.RemoteServices>, E> =>
  testServicesConfiguredBy({ services: AppRuntime.remoteAppServices(remote), config, terminal })

/** `appLayerWith` the default settings and the server on `port`. */
export const appLayerOn: {
  (terminal?: Layer.Layer<Terminal>): (port: number) => Layer.Layer<AppRuntime.AppServices>
  (port: number, terminal?: Layer.Layer<Terminal>): Layer.Layer<AppRuntime.AppServices>
} = Function.dual(
  (args) => Predicate.isNumber(args[0]),
  (...[port, terminal = recordingTerminal()]: [port: number, terminal?: Layer.Layer<Terminal>]) =>
    appLayerWith(appConfigTestLayer({ server: { port } }), terminal),
)

/** `appLayerWith`, with the app traced by a DevTools client of its own server, as `selfWatchedAppLayer` is. */
export const selfWatchedAppLayerWith = (
  ...[config, terminal = recordingTerminal()]: Configuration
): Layer.Layer<AppRuntime.AppServices> =>
  testServicesConfiguredBy({ services: AppRuntime.selfWatchedServices, config, terminal })
