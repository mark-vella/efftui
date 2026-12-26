import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Predicate from "effect/Predicate"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as Headers from "effect/http/Headers"

import { BunCrypto, BunHttpServer, BunServices } from "@effect/platform-bun"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import { ClientId, ClientName, ServerStatus } from "@efftui/devtools/domain.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { freePort } from "@efftui/testing/free-port.ts"
import { withLogLines } from "@efftui/testing/log-lines.ts"
import { connectMetricsApp, counter } from "@efftui/testing/metrics-app.ts"
import { apiClient, inSession, request, sessionApi, sessionCredentials } from "@efftui/testing/session-api.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import { reported, span } from "@efftui/tracer/fixtures.ts"

import { IngestStatus, SessionInfo, SessionNotReady } from "./Api.ts"
import { SessionEndpoint } from "./SessionEndpoint.ts"

const decodeInfo = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.toCodecJson(SessionInfo)))

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer))

const listening = DevToolsClients.use((clients) =>
  clients.status.pipe(Stream.filter(ServerStatus.$is("Listening")), Stream.runHead, Effect.flatMap(Effect.fromOption)),
)

const failed = DevToolsClients.use((clients) =>
  clients.status.pipe(Stream.filter(ServerStatus.$is("Failed")), Stream.runHead, Effect.flatMap(Effect.fromOption)),
)

describe("GET /api/info", () => {
  it.live("answers 503 with retry-after 1 and the info while the DevTools listener is stopped", () =>
    Effect.gen(function* () {
      const port = yield* freePort

      yield* inSession(
        Effect.gen(function* () {
          const session = yield* SessionEndpoint
          const credentials = yield* sessionCredentials
          const response = yield* request("GET", "/api/info", credentials)

          expect([response.status, Option.getOrUndefined(Headers.get(response.headers, "retry-after"))]).toEqual([
            503,
            "1",
          ])
          expect(decodeInfo(response.body)).toEqual({
            id: session.id,
            version: session.version,
            pid: process.pid,
            port,
            apiUrl: session.apiUrl,
            devtoolsUrl: `ws://localhost:${port}`,
            cwd: session.cwd,
            ingestStatus: IngestStatus.cases.Stopped.make({}),
          })
          expect(session.apiUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
          expect(session.apiUrl).not.toBe(`http://127.0.0.1:${port}`)
        }),
        { settings: { server: { port } } },
      )
    }),
  )

  it.live("answers 200 once the DevTools listener is listening, and the typed client reads it", () =>
    Effect.gen(function* () {
      const port = yield* freePort

      yield* inSession(
        Effect.gen(function* () {
          const client = yield* apiClient

          yield* DevToolsClients.use((clients) => clients.start(port))
          yield* listening

          const info = yield* client.session.info()

          expect([info.port, info.ingestStatus]).toEqual([port, IngestStatus.cases.Listening.make({ port })])
        }),
        { settings: { server: { port } } },
      )
    }),
  )

  it.live(
    "reports a port another process holds as Failed AddressInUse, and the typed client gets SessionNotReady",
    () =>
      Effect.gen(function* () {
        const port = yield* freePort

        yield* BunHttpServer.make({ port, hostname: "127.0.0.1" })

        yield* inSession(
          Effect.gen(function* () {
            const client = yield* apiClient

            yield* DevToolsClients.use((clients) => clients.start(port)).pipe(Effect.ignore)
            yield* failed

            const error = yield* client.session.info().pipe(Effect.flip)

            expect(error).toBeInstanceOf(SessionNotReady)
            expect(Predicate.isTagged(error, "SessionNotReady") ? error.info.ingestStatus : undefined).toEqual(
              IngestStatus.cases.Failed.make({ port, reason: "AddressInUse" }),
            )
          }),
          { settings: { server: { port } } },
        )
      }),
  )
})

describe("GET /api/session and /api/clients", () => {
  it.live("cwdMatch says whether the session's directory is the caller's directory or contains it", () =>
    inSession(
      Effect.gen(function* () {
        const client = yield* apiClient
        const { cwd } = yield* SessionEndpoint

        const matches = yield* Effect.forEach([cwd, `${cwd}/src/server`, `${cwd}-sibling`, `${cwd}/..`], (directory) =>
          client.session.session({ query: { cwd: directory } }).pipe(Effect.map((view) => view.cwdMatch)),
        )

        const unasked = yield* client.session.session({ query: {} })

        expect(matches).toEqual([true, true, false, false])
        expect("cwdMatch" in unasked).toBe(false)
      }),
    ),
  )

  it.live("the session and clients routes list a connected client, the active one, and polling", () =>
    Effect.gen(function* () {
      const port = yield* freePort

      yield* inSession(
        Effect.gen(function* () {
          const client = yield* apiClient

          yield* DevToolsClients.use((clients) => clients.start(port))
          yield* connectMetricsApp(port, [counter("requests", 1)], { name: "checkout" })
          yield* DevToolsClients.use((clients) =>
            clients.clients.pipe(
              Stream.filter((view) => view.clients.length === 1),
              Stream.runHead,
            ),
          )

          const page = yield* client.session.clients()
          const session = yield* client.session.session({ query: {} })

          expect(page.clients.map(({ id, name }) => [id, name])).toEqual([
            [ClientId.make(1), ClientName.make("checkout")],
          ])
          expect([page.active, page.meta]).toEqual([
            Option.some(ClientId.make(1)),
            { limit: 1, total: 1, returned: 1, truncated: false, byteBudgetReached: false, clippedValues: 0 },
          ])
          expect(session.clients).toEqual(page)
          expect(session.polling.intervalMillis).toBe(500)
          expect(session.info.ingestStatus).toEqual(IngestStatus.cases.Listening.make({ port }))
        }),
        { settings: { server: { port } } },
      )
    }),
  )
})

describe("the wire encoding", () => {
  it.live("an absent value is null", () =>
    inSession(
      Effect.gen(function* () {
        const credentials = yield* sessionCredentials

        yield* SpanStore.use((store) => store.ingest(reported(span({ spanId: "root", name: "root" }))))

        const body = (path: string) => request("GET", path, credentials).pipe(Effect.map((response) => response.body))

        const [clients, spans, detail, metrics] = yield* Effect.all([
          body("/api/clients"),
          body("/api/spans"),
          body("/api/spans/root"),
          body("/api/metrics"),
        ])

        expect([
          JSON.parse(clients).active,
          JSON.parse(spans).meta.nextCursor,
          JSON.parse(detail).span.parentId,
          JSON.parse(metrics).frame.clientId,
        ]).toEqual([null, null, null, null])
      }),
    ),
  )
})

describe("session password", () => {
  it.live("EFFTUI_PASSWORD from the environment is the password and is removed from the environment", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        process.env.EFFTUI_PASSWORD = "from-the-environment"
      }),
      () =>
        inSession(
          Effect.gen(function* () {
            const { password } = yield* SessionEndpoint

            expect([Redacted.value(password), process.env.EFFTUI_PASSWORD]).toEqual(["from-the-environment", undefined])
          }),
          { environment: { EFFTUI_PASSWORD: "from-the-environment" } },
        ),
      () =>
        Effect.sync(() => {
          delete process.env.EFFTUI_PASSWORD
        }),
    ),
  )

  it.live("without EFFTUI_PASSWORD each session draws its own 32-byte base64url password", () =>
    Effect.gen(function* () {
      const password = SessionEndpoint.useSync((session) => Redacted.value(session.password))
      const first = yield* inSession(password)
      const second = yield* inSession(password)

      expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/)
      expect(second).toMatch(/^[A-Za-z0-9_-]{43}$/)
      expect(first).not.toBe(second)
    }),
  )
})

describe("GET /openapi.json", () => {
  it.live("needs the password and lists every route", () =>
    inSession(
      Effect.gen(function* () {
        const credentials = yield* sessionCredentials
        const anonymous = yield* request("GET", "/openapi.json", {})
        const response = yield* request("GET", "/openapi.json", credentials)

        expect(anonymous.status).toBe(401)
        expect(Object.keys(JSON.parse(response.body).paths)).toEqual([
          "/api/info",
          "/api/session",
          "/api/clients",
          "/api/spans",
          "/api/spans/{spanId}",
          "/api/span-tree",
          "/api/spans/reset",
          "/api/metrics",
          "/api/metrics/history",
          "/api/metrics/refresh",
          "/api/debugger",
          "/api/debugger/context",
          "/api/debugger/span-stack",
          "/api/debugger/fibers",
          "/api/debugger/reveal",
          "/api/debugger/objects/{objectId}",
          "/api/debugger/lease",
          "/api/debugger/attach",
          "/api/debugger/detach",
          "/api/debugger/pause",
          "/api/debugger/resume",
          "/api/debugger/fibers/{fiberId}/interrupt",
          "/api/debugger/pause-on-defects",
          "/api/debugger/agent-control",
          "/api/clients/active",
          "/api/metrics/polling",
          "/api/metrics/reset",
          "/api/server/start",
          "/api/server/stop",
          "/api/server/toggle",
          "/api/export",
          "/api/events",
          "/openapi.json",
        ])
      }),
    ),
  )
})

describe("session API listener", () => {
  it.live("after the session closes its state directory retains only the unlocked start lock", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const stateHome = yield* fs.makeTempDirectoryScoped()

      yield* inSession(Effect.void, { environment: { XDG_STATE_HOME: stateHome } })

      expect(Array.sort(yield* fs.readDirectory(stateHome, { recursive: true }), Order.String)).toEqual([
        "efftui",
        "efftui/sessions",
        "efftui/sessions/34437.lock",
      ])
    }),
  )

  it.live("without a state directory the API still serves, and only the record is skipped with a warning", () =>
    Effect.gen(function* () {
      const { result, lines } = yield* withLogLines(
        apiClient.pipe(
          Effect.flatMap((client) => client.session.clients()),
          Effect.provide(sessionApi({}, {})),
        ),
      )

      expect(result.clients).toEqual([])
      expect(lines).toContainEqual(expect.stringContaining('message="Session record not published"'))
    }),
  )
})
