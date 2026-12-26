import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as Atom from "effect/reactivity/Atom"

import { BunCrypto, BunFileSystem, BunPath } from "@effect/platform-bun"
import type { CommandRequests } from "@efftui/commands/CommandRequests.ts"
import { commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import * as AppConfig from "@efftui/config/AppConfig.ts"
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
import type * as RemoteSession from "@efftui/remote/RemoteSession.ts"
import type { RemoteSessionIncompatible } from "@efftui/remote/errors.ts"
import { remoteServices } from "@efftui/remote/layer.ts"
import { configuredReferences, sessionServices } from "@efftui/serve/session.ts"
import * as SessionServer from "@efftui/server/SessionServer.ts"
import type { SessionExport } from "@efftui/session/SessionExport.ts"
import type { SessionWrites } from "@efftui/session/SessionWrites.ts"
import type { Terminal } from "@efftui/terminal/Terminal.ts"
import type { OmarchyTheme } from "@efftui/theme/OmarchyTheme.ts"
import { omarchyThemeLayer } from "@efftui/theme/OmarchyTheme.ts"
import type { ThemeState } from "@efftui/theme/ThemeState.ts"
import { themeStateLayer } from "@efftui/theme/ThemeState.ts"
import type { SpanStore } from "@efftui/tracer/SpanStore.ts"

import { tuiLogFile, withStateFileLogs } from "./logger.ts"

export type AppServices =
  | AppConfig.AppConfig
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

export const appServices = Layer.mergeAll(
  editorLayer,
  debugControlLayer,
  commandRequestsLayer,
  themeStateLayer,
  omarchyThemeLayer,
).pipe(Layer.provideMerge(sessionServices))

export const selfWatchedServices = serverStartedAtLaunch.pipe(Layer.provideMerge(watchedBySelf(appServices)))

const withSessionApi = (services: typeof appServices) =>
  SessionServer.layer(tuiLogFile).pipe(
    Layer.provide([BunFileSystem.layer, BunPath.layer, BunCrypto.layer]),
    Layer.catch((error) =>
      Layer.effectDiscard(Effect.logError("The session API did not start; API access is unavailable", error)),
    ),
    Layer.provideMerge(services),
  )

export const servicesConfiguredBy = <A, E>(options: {
  readonly services: Layer.Layer<A, E, Layer.Services<typeof appServices> | SessionConfig>
  readonly config: Layer.Layer<AppConfig.AppConfig>
  readonly terminal: Layer.Layer<Terminal>
}) =>
  options.services.pipe(
    Layer.provideMerge(options.terminal),
    Layer.provideMerge(configuredReferences),
    Layer.provideMerge(AppConfig.sessionConfigFromAppConfigLayer),
    Layer.provideMerge(options.config),
  )

/**
 * The app's services configured by the config file and drawing on `terminal`, with logs in the state file, serving the
 * session API and publishing its record while the app runs. When the API cannot start, the app runs without it and logs
 * why.
 */
export const appLayer = (terminal: Layer.Layer<Terminal>): Layer.Layer<AppServices> =>
  servicesConfiguredBy({ services: withSessionApi(appServices), config: AppConfig.appConfigLayer, terminal }).pipe(
    withStateFileLogs,
  )

/**
 * `appLayer`, with the app traced by a DevTools client of its own server, as `watchedBySelf` describes, and that server
 * started at launch.
 */
export const selfWatchedAppLayer = (terminal: Layer.Layer<Terminal>): Layer.Layer<AppServices> =>
  servicesConfiguredBy({
    services: withSessionApi(selfWatchedServices),
    config: AppConfig.appConfigLayer,
    terminal,
  }).pipe(withStateFileLogs)

export type RemoteServices = Layer.Success<ReturnType<typeof remoteServices>>

export const remoteAppServices = <A extends RemoteServices, E>(remote: Layer.Layer<A, E>) =>
  Layer.mergeAll(editorLayer, commandRequestsLayer, themeStateLayer, omarchyThemeLayer).pipe(Layer.provideMerge(remote))

/**
 * The app's services configured by the config file and drawing on `terminal`, with logs in the state file, reading and
 * writing the session at `endpoint` in another process through its API, and following it to where `relocate` finds it
 * after a lost connection. Fails with `RemoteSessionUnavailable` when the session sends no snapshot in time.
 */
export const remoteAppLayer = (options: {
  readonly endpoint: RemoteSession.RemoteEndpoint
  readonly relocate: RemoteSession.Relocate
  readonly access: RemoteSession.RemoteAccess
  readonly terminal: Layer.Layer<Terminal>
}): Layer.Layer<AppServices, RemoteSession.RemoteSessionUnavailable | RemoteSessionIncompatible> => {
  const services = remoteServices({
    endpoint: options.endpoint,
    relocate: options.relocate,
    access: options.access,
  }).pipe(Layer.provide(FetchHttpClient.layer), remoteAppServices)

  return servicesConfiguredBy({ services, config: AppConfig.appConfigLayer, terminal: options.terminal }).pipe(
    withStateFileLogs,
  )
}

const unsetAppLayer: AppLayer = Layer.effectContext<AppServices, never, never>(
  Effect.die("the app layer is unset: mount the app with runAppOn"),
)

const appLayerAtom = Atom.keepAlive(Atom.make(unsetAppLayer))

export const appRuntime = Atom.runtime((get) => get(appLayerAtom))

export const runAppOn = (layer: AppLayer) => Atom.initialValue(appLayerAtom, layer)
