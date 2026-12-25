import * as Array from "effect/Array"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as HttpApiClient from "effect/http-api/HttpApiClient"
import * as HttpApiMiddleware from "effect/http-api/HttpApiMiddleware"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as TestConsole from "effect/testing/TestConsole"

import { tuiLogFile } from "@efftui/app/logger.ts"
import { SessionConfig, SessionSettings } from "@efftui/config/SessionConfig.ts"
import { DebugAuthority, debugAuthorityLayer } from "@efftui/debugger/DebugAuthority.ts"
import * as DevToolsClients from "@efftui/devtools/clients.ts"
import type { MetricsPoller } from "@efftui/metrics/poller.ts"
import { metricsPollerLayer } from "@efftui/metrics/poller.ts"
import { Api, Authorization } from "@efftui/server/Api.ts"
import { SessionEndpoint } from "@efftui/server/SessionEndpoint.ts"
import * as SessionServer from "@efftui/server/SessionServer.ts"
import { Username } from "@efftui/server/auth.ts"
import { sessionExportLayer } from "@efftui/session/SessionExport.ts"
import { sessionWritesLayer } from "@efftui/session/SessionWrites.ts"
import type { SpanStore } from "@efftui/tracer/SpanStore.ts"
import { spanStoreLayer } from "@efftui/tracer/SpanStore.ts"

const collection = Layer.mergeAll(spanStoreLayer, metricsPollerLayer).pipe(
  Layer.provideMerge(DevToolsClients.devToolsClientsLayer),
)

type Collection = Layer.Layer<DevToolsClients.DevToolsClients | SpanStore | MetricsPoller>

const writesOver = (services: Collection) =>
  sessionWritesLayer.pipe(
    Layer.provideMerge(sessionExportLayer),
    Layer.provideMerge(services),
    Layer.provideMerge(
      Layer.effectContext(
        SessionConfig.useSync((config) => Context.make(DevToolsClients.ServerPort, config.settings.server.port)),
      ),
    ),
  )

type Settings = typeof SessionSettings.Encoded

const decodeSettings = Schema.decodeEffect(SessionSettings)

const servedSession = (
  settings: Settings,
  environment: Record<string, string>,
  services: Collection = collection,
  authority: Layer.Layer<DebugAuthority> = debugAuthorityLayer,
) =>
  SessionServer.layer(tuiLogFile).pipe(
    Layer.provideMerge(Layer.merge(writesOver(services), authority)),
    Layer.provideMerge(
      Layer.effect(
        SessionConfig,
        decodeSettings(settings).pipe(
          Effect.map((decoded) => SessionConfig.of({ settings: decoded, problem: Option.none() })),
          Effect.orDie,
        ),
      ),
    ),
    Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromUnknown(environment))),
  )

type SessionApi = ReturnType<typeof servedSession>

/**
 * The session API and its shared writes over `services` (by default real DevTools clients, span store and metrics
 * poller) and `authority` (by default the real debugger authority), configured by `settings` (missing keys take their
 * defaults, and the DevTools server binds `server.port`) and reading only the environment variables in `environment`.
 */
export const sessionApi: {
  (
    environment: Record<string, string>,
    services?: Collection,
    authority?: Layer.Layer<DebugAuthority>,
  ): (settings: Settings) => SessionApi
  (
    settings: Settings,
    environment: Record<string, string>,
    services?: Collection,
    authority?: Layer.Layer<DebugAuthority>,
  ): SessionApi
} = Function.dual((args) => Predicate.isNotUndefined(args[1]) && !Layer.isLayer(args[1]), servedSession)

type Session = {
  readonly settings?: Settings | undefined
  readonly environment?: Record<string, string> | undefined
  readonly services?: Collection | undefined
  readonly authority?: Layer.Layer<DebugAuthority> | undefined
}

const runInSession = <A, E, R>(body: Effect.Effect<A, E, R>, session: Session = {}) =>
  FileSystem.FileSystem.use((fs) => fs.makeTempDirectoryScoped({ prefix: "efftui-session-" })).pipe(
    Effect.flatMap((stateHome) =>
      body.pipe(
        Effect.provide(
          sessionApi(
            session.settings ?? {},
            { XDG_STATE_HOME: stateHome, ...session.environment },
            session.services,
            session.authority,
          ),
        ),
      ),
    ),
  )

type InSession<A, E, R> = ReturnType<typeof runInSession<A, E, R>>

/** Runs `body` inside `sessionApi`, with `XDG_STATE_HOME` a fresh temporary directory unless `environment` sets it. */
export const inSession: {
  (session?: Session): <A, E, R>(body: Effect.Effect<A, E, R>) => InSession<A, E, R>
  <A, E, R>(body: Effect.Effect<A, E, R>, session?: Session): InSession<A, E, R>
} = Function.dual((args) => Effect.isEffect(args[0]), runInSession)

export const apiClientWith = Effect.fnUntraced(function* (password: string) {
  const session = yield* SessionEndpoint

  return yield* HttpApiClient.make(Api, { baseUrl: session.apiUrl }).pipe(
    Effect.provide(
      HttpApiMiddleware.layerClient(Authorization, (options) =>
        options.next(HttpClientRequest.basicAuth(options.request, Username, password)),
      ),
    ),
  )
}, Effect.provide(FetchHttpClient.layer))

export const apiClient = SessionEndpoint.use((endpoint) => endpoint.password.pipe(Redacted.value, apiClientWith))

export const basic: {
  (password: string): (username: string) => string
  (username: string, password: string): string
} = Function.dual(2, (username: string, password: string) => `Basic ${btoa(`${username}:${password}`)}`)

export const sessionCredentials = SessionEndpoint.useSync((endpoint) => ({
  authorization: basic(Username, Redacted.value(endpoint.password)),
}))

/** Sends `json`, when given, as the raw JSON body. */
export const request = Effect.fnUntraced(function* (
  method: "GET" | "OPTIONS" | "POST" | "PUT" | "DELETE",
  path: string,
  headers: Record<string, string>,
  json?: string,
) {
  const session = yield* SessionEndpoint
  const base = HttpClientRequest.make(method)(`${session.apiUrl}${path}`, { headers })

  const response = yield* HttpClient.execute(
    json === undefined ? base : HttpClientRequest.bodyText(base, json, "application/json"),
  )

  const body = yield* response.text

  return { status: response.status, headers: response.headers, body }
}, Effect.provide(FetchHttpClient.layer))

/** Opens `GET /api/events` with `headers` and drains it in a scoped fiber, returned once the first event arrives. */
export const openEvents = Effect.fnUntraced(function* (headers: Record<string, string>) {
  const session = yield* SessionEndpoint
  const opened = yield* Deferred.make<void>()

  const response = yield* HttpClient.get(`${session.apiUrl}/api/events`, { headers })

  const reading = yield* response.stream.pipe(
    Stream.runForEach(() => Deferred.succeed(opened, undefined)),
    Effect.forkScoped,
  )

  yield* Deferred.await(opened)

  return reading
}, Effect.provide(FetchHttpClient.layer))

/** Waits until the debugger's controller was last seen at `millis`, which a closed lease-bearing response sets. */
export const lastSeenSettles = (millis: number) =>
  Effect.yieldNow.pipe(
    Effect.andThen(DebugAuthority.use((authority) => authority.status)),
    Effect.repeat({
      until: (status) => Option.exists(status.controller, (lease) => lease.lastSeen.epochMilliseconds === millis),
    }),
  )

export const sessionLog = Logger.layer([Logger.consoleLogFmt])

const claimWarning = /level=WARN .*message="A TUI claim from a consumer with no open event stream: [^"]+".*/

const claimWarningIn = (line: string) =>
  Option.fromNullOr(claimWarning.exec(line)).pipe(Option.map(([matched]) => matched.replace(/fiber=#\d+ /, "")))

export const claimWarnings = TestConsole.logLines.pipe(
  Effect.map(Function.flow(Array.filter(Predicate.isString), Array.map(claimWarningIn), Array.getSomes)),
)
