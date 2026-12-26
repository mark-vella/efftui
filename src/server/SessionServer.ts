import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import * as SecureRandom from "effect/crypto/SecureRandom"
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder"
import * as Etag from "effect/http/Etag"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServer from "effect/http/HttpServer"
import * as HttpServerError from "effect/http/HttpServerError"

import * as BunHttpPlatform from "@effect/platform-bun/BunHttpPlatform"
import * as BunHttpServer from "@effect/platform-bun/BunHttpServer"
import { SessionConfig } from "@efftui/config/SessionConfig.ts"
import { Loopback } from "@efftui/devtools/bun-websocket-server.ts"

import packageJson from "#package.json" with { type: "json" }

import { Api, InstanceId } from "./Api.ts"
import { SessionEndpoint } from "./SessionEndpoint.ts"
import { authorizationLayer, takeSessionPassword } from "./auth.ts"
import * as SessionEvents from "./events.ts"
import { DebuggerHandlers } from "./handlers/debugger.ts"
import { DocsHandlers } from "./handlers/docs.ts"
import { EventsHandlers } from "./handlers/events.ts"
import { MetricsHandlers } from "./handlers/metrics.ts"
import { SessionHandlers } from "./handlers/session.ts"
import { SpansHandlers } from "./handlers/spans.ts"
import { WritesHandlers } from "./handlers/writes.ts"
import { leaseActivityLayer } from "./lease.ts"
import { corsLayer, originGuardLayer } from "./origin.ts"
import { Pid, published } from "./record.ts"
import { spanTreeVersionsLayer } from "./span-sync.ts"

export const ApiListenPort = Context.Reference<number>("efftui/server/ApiListenPort", { defaultValue: () => 0 })

const listener = Layer.effect(
  HttpServer.HttpServer,
  Effect.gen(function* () {
    const { settings } = yield* SessionConfig
    const port = yield* ApiListenPort

    return yield* BunHttpServer.make({ port, hostname: Loopback, idleTimeout: settings.server.apiIdleTimeout }).pipe(
      Effect.catchDefect((cause) => new HttpServerError.ServeError({ cause })),
    )
  }),
)

const endpoint = Layer.effect(
  SessionEndpoint,
  Effect.gen(function* () {
    const server = yield* HttpServer.HttpServer
    const { settings } = yield* SessionConfig
    const random = yield* SecureRandom.SecureRandom
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const password = yield* takeSessionPassword
    const uuid = yield* random.uuidV4()
    const cwd = yield* fs.realPath(path.resolve())

    return SessionEndpoint.of({
      id: InstanceId.make(uuid),
      version: packageJson.version,
      pid: Pid.make(process.pid),
      cwd,
      port: settings.server.port,
      apiUrl: HttpServer.formatAddress(server.address),
      devtoolsUrl: `ws://localhost:${settings.server.port}`,
      password,
      published: false,
    })
  }),
)

const record = (logFile: (path: Path.Path) => Config.Config<string>) =>
  Layer.effect(
    SessionEndpoint,
    Effect.gen(function* () {
      const session = yield* SessionEndpoint

      const written = yield* Effect.gen(function* () {
        const path = yield* Path.Path
        const log = yield* logFile(path)

        return yield* published({
          id: session.id,
          version: session.version,
          pid: session.pid,
          cwd: session.cwd,
          port: session.port,
          apiUrl: session.apiUrl,
          devtoolsUrl: session.devtoolsUrl,
          password: session.password,
          log,
        })
      }).pipe(
        Effect.catchTags({
          ConfigError: (error) => Effect.logWarning("Session record not published", error).pipe(Effect.as(false)),
        }),
      )

      return SessionEndpoint.of({ ...session, published: written })
    }),
  )

const routes = Layer.mergeAll(HttpApiBuilder.layer(Api), corsLayer).pipe(
  Layer.provide([
    SessionHandlers,
    SpansHandlers,
    MetricsHandlers,
    DebuggerHandlers,
    WritesHandlers,
    EventsHandlers,
    DocsHandlers,
  ]),
  Layer.provide([
    authorizationLayer,
    originGuardLayer,
    leaseActivityLayer,
    spanTreeVersionsLayer,
    SessionEvents.eventStreamConsumersLayer,
  ]),
)

/**
 * The session API, inside whatever process collects the telemetry. It listens on an ephemeral `127.0.0.1` port, never
 * the DevTools port, and is published in the session record, whose `log` is the file `logFile` locates, from when its
 * routes serve until just before they stop. A listener that cannot open fails with `ServeError`.
 */
export const layer = (logFile: (path: Path.Path) => Config.Config<string>) =>
  Layer.merge(record(logFile), SessionEvents.eventStreamsClosingOnCloseLayer).pipe(
    Layer.provide(HttpRouter.serve(routes, { disableLogger: true })),
    Layer.provideMerge(endpoint),
    Layer.provide(listener),
    Layer.provide([BunHttpPlatform.layer, Etag.layerWeak, SessionEvents.eventStreamsClosingLayer]),
  )
