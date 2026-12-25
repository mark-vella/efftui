import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as String from "effect/String"
import * as Headers from "effect/http/Headers"
import * as HttpMiddleware from "effect/http/HttpMiddleware"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as Url from "effect/http/Url"

import { SessionConfig } from "@efftui/config/SessionConfig.ts"

import { OriginForbidden, OriginGuard } from "./Api.ts"

const loopbackOrigins = ["http://localhost:", "http://127.0.0.1:"]

const isLoopbackOrigin = (origin: string) =>
  Array.some(loopbackOrigins, (prefix) => Function.pipe(origin, String.startsWith(prefix)))

const hostOf = (origin: string) =>
  Url.fromString(origin).pipe(
    Result.getSuccess,
    Option.map((url) => url.host),
  )

const isSameHost = (origin: string, maybeHost: Option.Option<string>) =>
  Option.exists(maybeHost, (expected) => Option.contains(hostOf(origin), expected))

/**
 * An origin a browser page may call the API from: a loopback page, or one of the configured `cors` origins. The CORS
 * middleware also asks about requests without an `Origin`.
 */
const isAcceptedCorsOrigin = (cors: ReadonlyArray<string>) => (origin: string | undefined) =>
  origin !== undefined && (isLoopbackOrigin(origin) || Array.contains(cors, origin))

export const isAcceptedOrigin = (request: {
  readonly origin: Option.Option<string>
  readonly host: Option.Option<string>
  readonly cors: ReadonlyArray<string>
}) =>
  Option.match(request.origin, {
    onNone: () => true,
    onSome: (value) => isSameHost(value, request.host) || Function.pipe(value, isAcceptedCorsOrigin(request.cors)),
  })

export const originGuardLayer = Layer.effect(
  OriginGuard,
  SessionConfig.useSync((config) =>
    OriginGuard.of(
      Effect.fnUntraced(function* (handler) {
        const request = yield* HttpServerRequest.HttpServerRequest
        const maybeOrigin = Headers.get(request.headers, "origin")
        const maybeHost = Headers.get(request.headers, "host")

        if (isAcceptedOrigin({ origin: maybeOrigin, host: maybeHost, cors: config.settings.server.cors })) {
          return yield* handler
        }

        return yield* OriginForbidden.make({ origin: Option.getOrElse(maybeOrigin, () => "") })
      }),
    ),
  ),
)

export const corsLayer = Layer.unwrap(
  SessionConfig.useSync((config) =>
    HttpRouter.middleware(
      HttpMiddleware.cors({ allowedOrigins: isAcceptedCorsOrigin(config.settings.server.cors), maxAge: 86_400 }),
      { global: true },
    ),
  ),
)
