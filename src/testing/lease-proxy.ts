import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpMethod from "effect/http/HttpMethod"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServer from "effect/http/HttpServer"
import * as HttpServerResponse from "effect/http/HttpServerResponse"

import * as BunHttpServer from "@effect/platform-bun/BunHttpServer"

export const holdDetachReply = Effect.fn("Testing.holdDetachReply")(function* (apiUrl: string) {
  const http = yield* HttpClient.HttpClient
  const detached = yield* Deferred.make<void>()
  const release = yield* Deferred.make<void>()

  const route = HttpRouter.add(
    "*",
    "/*",
    Effect.fnUntraced(function* (request) {
      if (!HttpMethod.isHttpMethod(request.method)) {
        return HttpServerResponse.empty({ status: 405 })
      }

      const incoming = HttpClientRequest.make(request.method)(`${apiUrl}${request.url}`, { headers: request.headers })

      const sent = request.method === "POST" || request.method === "PUT" ? yield* request.text : undefined

      const response = yield* http.execute(
        sent === undefined ? incoming : HttpClientRequest.bodyText(incoming, sent, "application/json"),
      )

      const body = yield* response.text

      if (request.url === "/api/debugger/detach" && request.method === "POST") {
        yield* Deferred.succeed(detached, undefined)
        yield* Deferred.await(release)
      }

      return response.status === 204
        ? HttpServerResponse.empty({ status: 204, headers: response.headers })
        : HttpServerResponse.text(body, { status: response.status, headers: response.headers })
    }),
  )

  const context = yield* Layer.build(
    HttpRouter.serve(route, { disableLogger: true, disableListenLog: true }).pipe(
      Layer.provideMerge(BunHttpServer.layer({ hostname: "127.0.0.1", port: 0 })),
    ),
  )

  const server = Context.get(context, HttpServer.HttpServer)

  yield* Effect.addFinalizer(() => Deferred.succeed(release, undefined))

  return {
    apiUrl: HttpServer.formatAddress(server.address),
    detached: Deferred.await(detached),
    release: Deferred.succeed(release, undefined),
  }
}, Effect.provide(FetchHttpClient.layer))
