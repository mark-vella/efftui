import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Ref from "effect/Ref"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as Atom from "effect/reactivity/Atom"

import { BunCrypto, BunFileSystem, BunPath } from "@effect/platform-bun"
import type { CommandRequests } from "@efftui/commands/CommandRequests.ts"
import { commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import type { AppConfig } from "@efftui/config/AppConfig.ts"
import { sessionConfigFromAppConfigLayer, appConfigLayer, appConfigTestLayer } from "@efftui/config/AppConfig.ts"
import type { SessionConfig } from "@efftui/config/SessionConfig.ts"
import type { DebugControl } from "@efftui/debug/control.ts"
import { debugControlLayer } from "@efftui/debug/control.ts"
import type { DebugAuthority } from "@efftui/debugger/DebugAuthority.ts"
import { serverStartedAtLaunch } from "@efftui/devtools/clients.ts"
import type { DevToolsClients } from "@efftui/devtools/clients.ts"
import { watchedBySelf } from "@efftui/devtools/self-watch.ts"
import type { Editor } from "@efftui/editor/Editor.ts"
import { editorLayer } from "@efftui/editor/Editor.ts"
import type { MetricsPoller } from "@efftui/metrics/poller.ts"
import type { RemoteAccess, Relocate, RemoteEndpoint, RemoteSessionUnavailable } from "@efftui/remote/RemoteSession.ts"
import type { RemoteSessionIncompatible } from "@efftui/remote/errors.ts"
import { remoteServices } from "@efftui/remote/layer.ts"
import { configuredReferences, sessionServices } from "@efftui/serve/session.ts"
import * as SessionServer from "@efftui/server/SessionServer.ts"
import type { SessionExport } from "@efftui/session/SessionExport.ts"
import type { SessionWrites } from "@efftui/session/SessionWrites.ts"
import type { Terminal } from "@efftui/terminal/Terminal.ts"
import { terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import type { OmarchyTheme } from "@efftui/theme/OmarchyTheme.ts"
import { omarchyThemeLayer } from "@efftui/theme/OmarchyTheme.ts"
import type { ThemeState } from "@efftui/theme/ThemeState.ts"
import { themeStateLayer } from "@efftui/theme/ThemeState.ts"
import type { SpanStore } from "@efftui/tracer/SpanStore.ts"

import { tuiLogFile, withStateFileLogs } from "./logger.ts"

type AppServices =
  | AppConfig
  | SessionConfig
  | DevToolsClients
  | SpanStore
  | MetricsPoller
  | DebugAuthority
  | DebugControl
  | Terminal
  | Editor
  | SessionExport
  | SessionWrites
  | CommandRequests
  | ThemeState
  | OmarchyTheme

export type AppLayer = Layer.Layer<AppServices>

const appServices = Layer.mergeAll(
  editorLayer,
  debugControlLayer,
  commandRequestsLayer,
  themeStateLayer,
  omarchyThemeLayer,
).pipe(Layer.provideMerge(sessionServices))

const selfWatchedServices = serverStartedAtLaunch.pipe(Layer.provideMerge(watchedBySelf(appServices)))

const withSessionApi = (services: typeof appServices) =>
  SessionServer.layer(tuiLogFile).pipe(
    Layer.provide([BunFileSystem.layer, BunPath.layer, BunCrypto.layer]),
    Layer.catch((error) =>
      Layer.effectDiscard(Effect.logError("The session API did not start; API access is unavailable", error)),
    ),
    Layer.provideMerge(services),
  )

const servicesConfiguredBy = <A, E>(
  services: Layer.Layer<A, E, Layer.Services<typeof appServices> | SessionConfig>,
  config: Layer.Layer<AppConfig>,
  terminal: Layer.Layer<Terminal>,
) =>
  services.pipe(
    Layer.provideMerge(terminal),
    Layer.provideMerge(configuredReferences),
    Layer.provideMerge(sessionConfigFromAppConfigLayer),
    Layer.provideMerge(config),
  )

/**
 * The app's services configured by the config file and drawing on `terminal`, with logs in the state file, serving the
 * session API and publishing its record while the app runs. When the API cannot start, the app runs without it and logs
 * why.
 */
export const appLayer = (terminal: Layer.Layer<Terminal>): AppLayer =>
  withStateFileLogs(servicesConfiguredBy(withSessionApi(appServices), appConfigLayer, terminal))

/**
 * `appLayer`, with the app traced by a DevTools client of its own server, as `watchedBySelf` describes, and that server
 * started at launch.
 */
export const selfWatchedAppLayer = (terminal: Layer.Layer<Terminal>): AppLayer =>
  withStateFileLogs(servicesConfiguredBy(withSessionApi(selfWatchedServices), appConfigLayer, terminal))

type RemoteServices = Layer.Success<ReturnType<typeof remoteServices>>

const remoteAppServices = <A extends RemoteServices, E>(remote: Layer.Layer<A, E>) =>
  Layer.mergeAll(editorLayer, commandRequestsLayer, themeStateLayer, omarchyThemeLayer).pipe(Layer.provideMerge(remote))

/**
 * The app's services configured by the config file and drawing on `terminal`, with logs in the state file, reading and
 * writing the session at `endpoint` in another process through its API, and following it to where `relocate` finds it
 * after a lost connection. Fails with `RemoteSessionUnavailable` when the session sends no snapshot in time.
 */
export const remoteAppLayer = (
  endpoint: RemoteEndpoint,
  relocate: Relocate,
  terminal: Layer.Layer<Terminal>,
  access?: RemoteAccess,
): Layer.Layer<AppServices, RemoteSessionUnavailable | RemoteSessionIncompatible> =>
  withStateFileLogs(
    servicesConfiguredBy(
      remoteAppServices(remoteServices(endpoint, relocate, access).pipe(Layer.provide(FetchHttpClient.layer))),
      appConfigLayer,
      terminal,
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
export const appLayerWith = (config: Layer.Layer<AppConfig>, terminal = recordingTerminal()): AppLayer =>
  testServicesConfiguredBy(appServices, config, terminal)

/** `appLayerWith`, with the collection services `remote` reads from a session in another process. */
export const remoteAppLayerWith = <A extends RemoteServices, E>(
  remote: Layer.Layer<A, E>,
  config: Layer.Layer<AppConfig>,
  terminal = recordingTerminal(),
) => testServicesConfiguredBy(remoteAppServices(remote), config, terminal)

/** `appLayerWith` the default settings and the server on `port`. */
export const appLayerOn = (port: number, terminal = recordingTerminal()): AppLayer =>
  appLayerWith(appConfigTestLayer({ server: { port } }), terminal)

/** `appLayerWith`, with the app traced by a DevTools client of its own server, as `selfWatchedAppLayer` is. */
export const selfWatchedAppLayerWith = (config: Layer.Layer<AppConfig>, terminal = recordingTerminal()): AppLayer =>
  testServicesConfiguredBy(selfWatchedServices, config, terminal)

const unsetAppLayer: AppLayer = Layer.effectContext<AppServices, never, never>(
  Effect.die("the app layer is unset: mount the app with runAppOn"),
)

const appLayerAtom = Atom.keepAlive(Atom.make(unsetAppLayer))

export const appRuntime = Atom.runtime((get) => get(appLayerAtom))

export const runAppOn = (layer: AppLayer) => Atom.initialValue(appLayerAtom, layer)
