import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Path from "effect/Path"
import * as Queue from "effect/Queue"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import * as BunWebSocketServer from "@efftui/devtools/bun-websocket-server.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import { ClientId, ServerStatus } from "@efftui/devtools/domain.ts"
import { MetricsFrame, SelectionGeneration } from "@efftui/metrics/frame.ts"
import { PollingStatus } from "@efftui/metrics/polling.ts"
import * as Api from "@efftui/server/Api.ts"
import type { Consumer } from "@efftui/session/consumer.ts"
import { SessionRevision } from "@efftui/session/writes.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { freePort } from "@efftui/testing/free-port.ts"
import { withLogLines } from "@efftui/testing/log-lines.ts"
import { connectMetricsApp, counter } from "@efftui/testing/metrics-app.ts"
import * as SessionApi from "@efftui/testing/session-api.ts"

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer))

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

const claude: Consumer = { kind: "agent", name: "claude" }

const asClaude = { "x-efftui-consumer": claude }

const revision = (value: number) => SessionRevision.make(value)

const clientsWhere = (count: number) =>
  DevToolsClients.use((clients) =>
    clients.clients.pipe(
      Stream.filter((view) => view.clients.length === count),
      Stream.runHead,
    ),
  )

const recordStatuses = Effect.gen(function* () {
  const clients = yield* DevToolsClients
  const recorded = yield* Queue.unbounded<ServerStatus>()

  yield* clients.status.pipe(
    Stream.runForEach((status) => Queue.offer(recorded, status)),
    Effect.forkScoped,
  )

  return (count: number) =>
    Effect.replicateEffect(Queue.take(recorded), count).pipe(
      Effect.timeout(Duration.seconds(3)),
      Effect.zipWith(Queue.poll(recorded), (seen, maybeExtra) => [...seen, ...Option.toArray(maybeExtra)]),
    )
})

const statusLabel = ServerStatus.$match({
  Stopped: () => "stopped",
  Starting: (starting) => `starting on ${starting.port}`,
  Listening: (listening) => `listening on ${listening.port}`,
  Failed: (failed) => `failed on ${failed.port}`,
})

describe("shared writes over HTTP", () => {
  it.live(
    "each write answers and logs its revision and consumer, and the session shows the last one",
    () =>
      Effect.gen(function* () {
        const port = yield* freePort

        const { result, lines } = yield* withLogLines(
          SessionApi.inSession(
            Effect.gen(function* () {
              const client = yield* SessionApi.apiClient
              const started = yield* client.writes.startServer({ headers: asClaude })

              yield* connectMetricsApp(port, [counter("requests", 1)], { name: "first" })
              yield* connectMetricsApp(port, [counter("requests", 2)], { name: "second" })
              yield* clientsWhere(2)

              const selected = yield* client.writes.selectClient({
                headers: asClaude,
                payload: { clientId: ClientId.make(2) },
              })

              const polling = yield* client.writes.setPolling({
                headers: { "x-efftui-consumer": { kind: "tui", name: "remote" } },
                payload: { intervalMillis: 250 },
              })

              const reset = yield* client.writes.resetMetrics({ headers: {} })
              const session = yield* client.session.session({ query: {} })

              return { started, selected, polling, reset, session }
            }),
            { settings: { server: { port } } },
          ),
        )

        expect(result.started).toMatchObject({
          ingestStatus: Api.IngestStatus.cases.Listening.make({ port }),
          revision: revision(1),
          consumer: claude,
        })
        expect(result.selected).toMatchObject({
          previous: Option.some(ClientId.make(1)),
          active: ClientId.make(2),
          revision: revision(2),
          consumer: claude,
        })
        expect(result.polling).toMatchObject({
          status: PollingStatus.cases.Polling.make({ clientId: ClientId.make(2) }),
          intervalMillis: 250,
          revision: revision(3),
          consumer: { kind: "tui", name: "remote" },
        })
        expect(result.reset).toMatchObject({
          status: PollingStatus.cases.Paused.make({ clientId: ClientId.make(2) }),
          intervalMillis: 250,
          revision: revision(4),
          consumer: { kind: "agent", name: "unnamed" },
        })
        expect([
          result.session.writes.revision,
          Option.map(result.session.writes.last, (last) => ({
            revision: last.revision,
            consumer: last.consumer,
            write: last.write,
          })),
        ]).toEqual([
          revision(4),
          Option.some({ revision: revision(4), consumer: { kind: "agent", name: "unnamed" }, write: "ResetMetrics" }),
        ])
        expect(Array.filter(lines, (line) => line.includes('message="Shared write"'))).toEqual([
          `level=INFO message="Shared write" session.write=StartServer session.consumer=agent:claude session.revision=1 port=${port}`,
          `level=INFO message="Shared write" session.write=SelectClient session.consumer=agent:claude session.revision=2 clientId=2 previousClientId=1`,
          `level=INFO message="Shared write" session.write=SetPolling session.consumer=tui:remote session.revision=3 intervalMillis=250 paused=null`,
          `level=INFO message="Shared write" session.write=ResetMetrics session.consumer=agent:unnamed session.revision=4`,
        ])
      }),
    10_000,
  )

  it.live("a write without the consumer header is attributed to agent:unnamed, and a malformed one is refused", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const credentials = yield* SessionApi.sessionCredentials
        const unnamed = yield* SessionApi.request("POST", "/api/metrics/reset", credentials)

        const malformed = yield* SessionApi.request("POST", "/api/metrics/reset", {
          ...credentials,
          "x-efftui-consumer": "robot",
        })

        const named = yield* SessionApi.request("POST", "/api/metrics/reset", {
          ...credentials,
          "x-efftui-consumer": "agent:codex:review",
        })

        const unnamedWrite = yield* decodeJson(unnamed.body)
        const namedWrite = yield* decodeJson(named.body)

        expect(unnamed.status).toBe(200)
        expect(unnamedWrite).toMatchObject({
          status: PollingStatus.cases.Idle.make({}),
          intervalMillis: 500,
          revision: 1,
          consumer: { kind: "agent", name: "unnamed" },
        })
        expect(malformed.status).toBe(400)
        expect(namedWrite).toHaveProperty("consumer", { kind: "agent", name: "codex:review" })
      }),
    ),
  )

  it.live("selecting a client answers once the metrics follow it, with an empty frame for everyone", () =>
    Effect.gen(function* () {
      const port = yield* freePort

      yield* SessionApi.inSession(
        Effect.gen(function* () {
          const client = yield* SessionApi.apiClient

          yield* client.writes.startServer({ headers: {} })
          yield* connectMetricsApp(port, [counter("requests", 1)], { name: "first" })
          yield* connectMetricsApp(port, [counter("requests", 2)], { name: "second", unanswered: [1] })
          yield* clientsWhere(2)

          const before = yield* client.metrics
            .current({ query: {} })
            .pipe(Effect.repeat({ until: (polled) => MetricsFrame.guards.Observed(polled.frame) }))

          yield* client.writes.selectClient({ headers: {}, payload: { clientId: ClientId.make(2) } })

          const after = yield* client.metrics.current({ query: {} })
          const clients = yield* client.session.clients()

          expect(before.frame.selectionGeneration).toBe(SelectionGeneration.make(1))
          expect([after.status, after.frame, clients.active]).toEqual([
            PollingStatus.cases.Polling.make({ clientId: ClientId.make(2) }),
            MetricsFrame.cases.Empty.make({
              clientId: Option.some(ClientId.make(2)),
              selectionGeneration: SelectionGeneration.make(2),
            }),
            Option.some(ClientId.make(2)),
          ])
        }),
        { settings: { server: { port } } },
      )
    }),
  )

  it.live("of two writes to the active client at once, the one with the later revision holds", () =>
    Effect.gen(function* () {
      const port = yield* freePort

      yield* SessionApi.inSession(
        Effect.gen(function* () {
          const client = yield* SessionApi.apiClient

          yield* client.writes.startServer({ headers: {} })
          yield* connectMetricsApp(port, [counter("requests", 1)], { name: "first" })
          yield* connectMetricsApp(port, [counter("requests", 2)], { name: "second" })
          yield* connectMetricsApp(port, [counter("requests", 3)], { name: "third" })
          yield* clientsWhere(3)

          const writes = yield* Effect.all(
            [
              client.writes.selectClient({ headers: {}, payload: { clientId: ClientId.make(2) } }),
              client.writes.selectClient({ headers: {}, payload: { clientId: ClientId.make(3) } }),
            ],
            { concurrency: 2 },
          )

          const clients = yield* client.session.clients()
          const metrics = yield* client.metrics.current({ query: {} })

          const maybeLast = Array.findFirst(writes, (write) => write.revision === revision(3))
          const maybeLastActive = Option.map(maybeLast, (write) => write.active)

          expect(
            Array.sort(
              Array.map(writes, (write) => write.revision),
              Order.Number,
            ),
          ).toEqual([revision(2), revision(3)])
          expect([clients.active, Option.some(metrics.frame.selectionGeneration)]).toEqual([
            maybeLastActive,
            Option.some(SelectionGeneration.make(3)),
          ])
        }),
        { settings: { server: { port } } },
      )
    }),
  )

  it.live("selecting a client that is not connected is 404 ClientNotConnected and leaves the revision alone", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const client = yield* SessionApi.apiClient

        const error = yield* client.writes
          .selectClient({ headers: asClaude, payload: { clientId: ClientId.make(9) } })
          .pipe(Effect.flip)

        const credentials = yield* SessionApi.sessionCredentials
        const raw = yield* SessionApi.request("PUT", "/api/clients/active", credentials, `{"clientId":9}`)
        const session = yield* client.session.session({ query: {} })

        expect(error).toEqual(Api.ClientNotConnected.make({ clientId: ClientId.make(9) }))
        expect([raw.status, raw.body]).toEqual([404, '{"_tag":"ClientNotConnected","clientId":9}'])
        expect(session.writes).toEqual({ revision: revision(0), last: Option.none() })
      }),
    ),
  )

  it.live("PUT /api/metrics/polling accepts any positive finite interval and refuses the rest with 400", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const credentials = yield* SessionApi.sessionCredentials

        const statuses = yield* Effect.forEach(
          ["0.5", "0", "-250", '"fast"', "1e400"],
          (intervalMillis) =>
            SessionApi.request("PUT", "/api/metrics/polling", credentials, `{"intervalMillis":${intervalMillis}}`).pipe(
              Effect.map((response) => response.status),
            ),
          { concurrency: 1 },
        )

        expect(statuses).toEqual([200, 400, 400, 400, 400])
      }),
    ),
  )

  it.live("paused: true stops polling and keeps the frame, and paused: false polls again", () =>
    Effect.gen(function* () {
      const port = yield* freePort

      yield* SessionApi.inSession(
        Effect.gen(function* () {
          const client = yield* SessionApi.apiClient

          yield* client.writes.startServer({ headers: {} })

          const app = yield* connectMetricsApp(port, [counter("requests", 4)])

          yield* app.requested(1)

          const observed = yield* client.metrics
            .current({ query: {} })
            .pipe(Effect.repeat({ until: (polled) => MetricsFrame.guards.Observed(polled.frame) }))

          const paused = yield* client.writes.setPolling({ headers: {}, payload: { paused: true } })
          const kept = yield* client.metrics.current({ query: {} })
          const resumed = yield* client.writes.setPolling({ headers: {}, payload: { paused: false } })

          expect(paused.status).toEqual(PollingStatus.cases.Paused.make({ clientId: ClientId.make(1) }))
          expect(kept.frame).toEqual(observed.frame)
          expect(resumed.status).toEqual(PollingStatus.cases.Polling.make({ clientId: ClientId.make(1) }))
        }),
        { settings: { server: { port } } },
      )
    }),
  )
})

describe("POST /api/server/start", () => {
  it.live("with the port held by another listener it is 409 IngestUnavailable each time and binds no other port", () =>
    Effect.gen(function* () {
      const occupied = yield* BunWebSocketServer.make(0)
      const port = occupied.address.port

      yield* SessionApi.inSession(
        Effect.gen(function* () {
          const client = yield* SessionApi.apiClient
          const statuses = yield* recordStatuses
          const first = yield* client.writes.startServer({ headers: asClaude }).pipe(Effect.flip)
          const second = yield* client.writes.startServer({ headers: asClaude }).pipe(Effect.flip)
          const session = yield* client.session.session({ query: {} })
          const seen = yield* statuses(5)

          expect([first, second]).toEqual([
            Api.IngestUnavailable.make({ port, reason: "AddressInUse" }),
            Api.IngestUnavailable.make({ port, reason: "AddressInUse" }),
          ])
          expect(Array.map(seen, statusLabel)).toEqual([
            "stopped",
            `starting on ${port}`,
            `failed on ${port}`,
            `starting on ${port}`,
            `failed on ${port}`,
          ])
          expect([session.info.ingestStatus, session.writes.revision]).toEqual([
            Api.IngestStatus.cases.Failed.make({ port, reason: "AddressInUse" }),
            revision(0),
          ])
        }),
        { settings: { server: { port } } },
      )
    }).pipe(Effect.scoped),
  )

  it.live("once the port is free it binds it, and a second start keeps the listener it has", () =>
    Effect.gen(function* () {
      const port = yield* freePort

      yield* SessionApi.inSession(
        Effect.gen(function* () {
          const client = yield* SessionApi.apiClient
          const statuses = yield* recordStatuses
          const first = yield* client.writes.startServer({ headers: {} })
          const second = yield* client.writes.startServer({ headers: {} })
          const seen = yield* statuses(3)

          expect([first.ingestStatus, second.ingestStatus]).toEqual([
            Api.IngestStatus.cases.Listening.make({ port }),
            Api.IngestStatus.cases.Listening.make({ port }),
          ])
          expect([first.revision, second.revision]).toEqual([revision(1), revision(2)])
          expect(Array.map(seen, statusLabel)).toEqual(["stopped", `starting on ${port}`, `listening on ${port}`])
        }),
        { settings: { server: { port } } },
      )
    }),
  )
})

describe("POST /api/export", () => {
  it.live("writes the session to the exports directory and answers with the file and its counts", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const stateHome = yield* fs.makeTempDirectoryScoped()

      yield* SessionApi.inSession(
        Effect.gen(function* () {
          const client = yield* SessionApi.apiClient
          const exported = yield* client.writes.exportSession({ headers: asClaude })
          const exists = yield* fs.exists(exported.file)

          expect({ ...exported, file: path.dirname(exported.file) }).toMatchObject({
            file: `${stateHome}/efftui/exports`,
            spans: 0,
            metrics: 0,
            revision: revision(1),
            consumer: claude,
          })
          expect(exists).toBe(true)
        }),
        { environment: { XDG_STATE_HOME: stateHome } },
      )
    }),
  )

  it.live("answers 500 SessionExportFailed with what failed when the exports directory cannot be made", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped()
      const stateHome = path.join(directory, "a-file")

      yield* fs.writeFileString(stateHome, "not a directory")

      yield* SessionApi.inSession(
        Effect.gen(function* () {
          const client = yield* SessionApi.apiClient
          const failure = yield* client.writes.exportSession({ headers: {} }).pipe(Effect.flip)
          const credentials = yield* SessionApi.sessionCredentials
          const raw = yield* SessionApi.request("POST", "/api/export", credentials)
          const session = yield* client.session.session({ query: {} })

          expect(failure).toEqual(Api.SessionExportFailed.make({ kind: "WriteFailed" }))
          expect([raw.status, raw.body]).toEqual([500, '{"_tag":"SessionExportFailed","kind":"WriteFailed"}'])
          expect(session.writes.revision).toBe(revision(0))
        }),
        { environment: { XDG_STATE_HOME: stateHome } },
      )
    }),
  )
})

it.live("a polling interval that rounds to zero answers typed 400 and leaves the revision unchanged", () =>
  SessionApi.inSession(
    Effect.gen(function* () {
      const credentials = yield* SessionApi.sessionCredentials

      const response = yield* SessionApi.request(
        "PUT",
        "/api/metrics/polling",
        credentials,
        '{"intervalMillis":0.0000001}',
      )

      const client = yield* SessionApi.apiClient

      const failure = yield* client.writes
        .setPolling({ headers: {}, payload: { intervalMillis: 0.0000001 } })
        .pipe(Effect.flip)

      const session = yield* client.session.session({ query: {} })

      expect([response.status, response.body]).toEqual([400, '{"_tag":"InvalidPollInterval","intervalMillis":1e-7}'])
      expect(failure.message).toBe(
        "Polling interval 1e-7ms rounds to zero at nanosecond precision. Increase the interval, for example to 1ms",
      )
      expect([session.writes.revision, session.writes.last, session.polling.intervalMillis]).toEqual([
        0,
        Option.none(),
        500,
      ])
    }),
  ),
)
