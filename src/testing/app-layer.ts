import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"

import { appServices, remoteAppServices, selfWatchedServices, servicesConfiguredBy } from "@efftui/app/runtime.ts"
import type { AppServices, RemoteServices } from "@efftui/app/runtime.ts"
import { AppConfig, Settings } from "@efftui/config/AppConfig.ts"
import type { SessionConfig } from "@efftui/config/SessionConfig.ts"
import { terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import type { Terminal } from "@efftui/terminal/Terminal.ts"

/** `file` decoded as if it were the config file, with no problem. */
export const appConfigTestLayer = (file: typeof Settings.Encoded = {}) =>
  Layer.effect(
    AppConfig,
    Schema.decodeEffect(Settings)(file).pipe(
      Effect.map((settings) => AppConfig.of({ settings, problem: Option.none() })),
      Effect.orDie,
    ),
  )

const recordingTerminal = () => terminalRecordingLayer(Ref.makeUnsafe<ReadonlyArray<string>>([]))

const testServicesConfiguredBy = <A, E>(
  services: Layer.Layer<A, E, Layer.Services<typeof appServices> | SessionConfig>,
  config: Layer.Layer<AppConfig>,
  terminal: Layer.Layer<Terminal>,
) =>
  servicesConfiguredBy(services, config, terminal).pipe(
    Layer.provideMerge(Logger.layer([Logger.tracerLogger])),
    Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromUnknown({}))),
  )

/**
 * The app's services configured by `config` and drawing on `terminal`, for tests: logs stay off the terminal and out
 * of the state file, and no environment variable is read, so no editor, state directory or Omarchy theme of the machine
 * running the tests is used. The default terminal records copied text rather than writing it.
 */
export const appLayerWith = (
  config: Layer.Layer<AppConfig>,
  terminal = recordingTerminal(),
): Layer.Layer<AppServices> => testServicesConfiguredBy(appServices, config, terminal)

/** `appLayerWith`, with the collection services `remote` reads from a session in another process. */
export const remoteAppLayerWith = <A extends RemoteServices, E>(
  remote: Layer.Layer<A, E>,
  config: Layer.Layer<AppConfig>,
  terminal = recordingTerminal(),
): Layer.Layer<A | Exclude<AppServices, RemoteServices>, E> =>
  testServicesConfiguredBy(remoteAppServices(remote), config, terminal)

/** `appLayerWith` the default settings and the server on `port`. */
export const appLayerOn = (port: number, terminal = recordingTerminal()): Layer.Layer<AppServices> =>
  appLayerWith(appConfigTestLayer({ server: { port } }), terminal)

/** `appLayerWith`, with the app traced by a DevTools client of its own server, as `selfWatchedAppLayer` is. */
export const selfWatchedAppLayerWith = (
  config: Layer.Layer<AppConfig>,
  terminal = recordingTerminal(),
): Layer.Layer<AppServices> => testServicesConfiguredBy(selfWatchedServices, config, terminal)
