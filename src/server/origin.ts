import { Array, Effect, Layer, Option, Result, String } from "effect"
import { Headers, HttpMiddleware, HttpRouter, HttpServerRequest, Url } from "effect/http"

import { SessionConfig } from "@efftui/config/SessionConfig.ts"

import { OriginForbidden, OriginGuard } from "./Api.ts"

const loopbackOrigins = ["http://localhost:", "http://127.0.0.1:"]

const isLoopbackOrigin = (origin: string) => Array.some(loopbackOrigins, (prefix) => String.startsWith(prefix)(origin))

const hostOf = (origin: string) => Option.map(Result.getSuccess(Url.fromString(origin)), (url) => url.host)

const isSameHost = (origin: string, host: Option.Option<string>) =>
  Option.exists(host, (expected) => Option.contains(hostOf(origin), expected))

/**
 * An origin a browser page may call the API from: a loopback page, or one of the configured `cors` origins. The CORS
 * middleware also asks about requests without an `Origin`.
 */
const isAcceptedCorsOrigin = (cors: ReadonlyArray<string>) => (origin: string | undefined) =>
  origin !== undefined && (isLoopbackOrigin(origin) || Array.contains(cors, origin))

export const isAcceptedOrigin = (
  origin: Option.Option<string>,
  host: Option.Option<string>,
  cors: ReadonlyArray<string>,
) =>
  Option.match(origin, {
    onNone: () => true,
    onSome: (value) => isSameHost(value, host) || isAcceptedCorsOrigin(cors)(value),
  })

export const originGuardLayer = Layer.effect(
  OriginGuard,
  SessionConfig.useSync(({ settings }) =>
    OriginGuard.of(
      Effect.fnUntraced(function* (handler) {
        const request = yield* HttpServerRequest.HttpServerRequest
        const origin = Headers.get(request.headers, "origin")

        if (isAcceptedOrigin(origin, Headers.get(request.headers, "host"), settings.server.cors)) {
          return yield* handler
        }

        return yield* new OriginForbidden({ origin: Option.getOrElse(origin, () => "") })
      }),
    ),
  ),
)

export const corsLayer = Layer.unwrap(
  SessionConfig.useSync(({ settings }) =>
    HttpRouter.middleware(
      HttpMiddleware.cors({ allowedOrigins: isAcceptedCorsOrigin(settings.server.cors), maxAge: 86_400 }),
      { global: true },
    ),
  ),
)
