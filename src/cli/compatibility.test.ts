import { expect } from "bun:test"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import * as Struct from "effect/Struct"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as HttpMethod from "effect/http/HttpMethod"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServer from "effect/http/HttpServer"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { BunCrypto, BunHttpServer, BunServices } from "@effect/platform-bun"
import { PollingWritten } from "@efftui/server/Api.ts"
import { SessionEndpoint } from "@efftui/server/SessionEndpoint.ts"
import { SessionRecord } from "@efftui/server/record.ts"
import { runAgentCli } from "@efftui/testing/agent-cli.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { freePort } from "@efftui/testing/free-port.ts"
import { apiClient, inSession } from "@efftui/testing/session-api.ts"

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer))

for (const bodyKind of ["missingFields", "invalidJson"] as const) {
  it.live(
    `an undecodable ${bodyKind} write reply reports uncertainty once while the real session retains the write`,
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const serverHome = yield* fs.makeTempDirectoryScoped()
        const clientHome = yield* fs.makeTempDirectoryScoped()
        const port = yield* freePort
        const writes = yield* Ref.make(0)

        yield* inSession(
          Effect.gen(function* () {
            const endpoint = yield* SessionEndpoint
            const http = yield* HttpClient.HttpClient

            const route = HttpRouter.add(
              "*",
              "/*",
              Effect.fnUntraced(function* (request) {
                if (!HttpMethod.isHttpMethod(request.method)) {
                  return HttpServerResponse.empty({ status: 405 })
                }

                const incoming = Function.pipe(
                  `${endpoint.apiUrl}${request.url}`,
                  HttpClientRequest.make(request.method),
                  HttpClientRequest.setHeaders(request.headers),
                )

                const withBody = request.text.pipe(
                  Effect.map((text) => HttpClientRequest.bodyText(incoming, text, "application/json")),
                )

                const forwarded = yield* request.method === "PUT" ? withBody : Effect.succeed(incoming)
                const response = yield* http.execute(forwarded)

                if (request.method !== "PUT" || request.url !== "/api/metrics/polling") {
                  const reply = yield* response.text

                  return HttpServerResponse.text(reply, { status: response.status, headers: response.headers })
                }

                yield* Ref.update(writes, (count) => count + 1)

                const written = yield* response.pipe(
                  HttpClientResponse.filterStatusOk,
                  Effect.flatMap(HttpClientResponse.schemaBodyJson(Schema.toCodecJson(PollingWritten))),
                )

                const encoded = yield* Function.pipe(written, Schema.encodeEffect(PollingWritten))

                const body = yield* Function.pipe(
                  Struct.omit(encoded, ["projection", "instanceId"]),
                  Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown)),
                )

                return HttpServerResponse.text(bodyKind === "missingFields" ? body : "{", {
                  status: response.status,
                  headers: response.headers,
                })
              }),
            )

            const proxy = yield* Layer.build(
              HttpRouter.serve(route, { disableLogger: true, disableListenLog: true }).pipe(
                Layer.provideMerge(BunHttpServer.layer({ hostname: "127.0.0.1", port: 0 })),
              ),
            )

            const apiUrl = HttpServer.formatAddress(Context.get(proxy, HttpServer.HttpServer).address)
            const directory = path.join(clientHome, "state", "efftui", "sessions")

            const original = yield* fs
              .readFileString(path.join(serverHome, "efftui", "sessions", `${port}.json`))
              .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(SessionRecord))))

            const record = yield* Function.pipe(
              { ...original, apiUrl },
              Schema.encodeEffect(Schema.fromJsonString(SessionRecord)),
            )

            yield* fs.makeDirectory(directory, { recursive: true })
            yield* fs.writeFileString(path.join(directory, `${port}.json`), record)

            const cwd = yield* fs.realPath(".")

            const result = yield* runAgentCli(["polling", "--interval", "750", "--port", String(port), "--adopt"], {
              home: clientHome,
              cwd,
            })

            const outcome = yield* Function.pipe(
              result.stdout,
              Schema.decodeEffect(Schema.fromJsonString(Schema.JsonObject)),
            )

            const client = yield* apiClient
            const current = yield* client.session.session({ query: {} })

            expect(result.exitCode).toBe(ChildProcessSpawner.ExitCode(1))
            expect(outcome).toHaveProperty("_tag", "Cli.WriteOutcomeUnknown")
            expect(result.stderr).toContain("response this efftui cannot read")
            expect(result.stderr).toContain("write may have been applied")
            expect(current.polling.intervalMillis).toBe(750)
            const writeCount = yield* Ref.get(writes)
            expect(writeCount).toBe(1)
          }).pipe(Effect.provide(FetchHttpClient.layer)),
          { settings: { server: { port } }, environment: { XDG_STATE_HOME: serverHome } },
        )
      }),
    15_000,
  )
}
