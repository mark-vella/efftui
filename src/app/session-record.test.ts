import { describe, expect } from "bun:test"
import * as EffectArray from "effect/Array"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Order from "effect/Order"
import * as Path from "effect/Path"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"

import { BunHttpServer, BunServices } from "@effect/platform-bun"
import { jsonLiteral } from "@efftui/debugger/json-literal.ts"
import { ApiListenPort } from "@efftui/server/SessionServer.ts"
import { Username } from "@efftui/server/auth.ts"
import { SessionRecord } from "@efftui/server/record.ts"
import { terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { freePort } from "@efftui/testing/free-port.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"

import packageJson from "#package.json" with { type: "json" }

import { appLayer } from "./runtime.ts"

const it = testEffect(BunServices.layer)

const recordingTerminal = terminalRecordingLayer(Ref.makeUnsafe<ReadonlyArray<string>>([]))

const decodeRecord = Schema.decodeUnknownEffect(Schema.fromJsonString(SessionRecord))

const decodeWritten = Schema.decodeEffect(Schema.fromJsonString(Schema.Struct({ password: Schema.String })))

const stateHomeWithApp = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const stateHome = yield* fs.makeTempDirectoryScoped()

  return {
    stateHome,
    recordFile: path.join(stateHome, "efftui", "sessions", "34437.json"),
    logFile: path.join(stateHome, "efftui", "log", "tui.log"),
    app: appLayer(recordingTerminal).pipe(
      Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromUnknown({ XDG_STATE_HOME: stateHome }))),
    ),
  }
})

const logOnceItHas = (logFile: string, message: string) =>
  FileSystem.FileSystem.use((fs) => fs.readFileString(logFile)).pipe(
    Effect.orElseSucceed(() => ""),
    Effect.repeat({
      until: (contents) => contents.includes(message),
      schedule: Schedule.spaced("50 millis"),
      times: 60,
    }),
  )

const infoStatus = (record: SessionRecord) =>
  HttpClient.execute(
    HttpClientRequest.get(`${record.apiUrl}/api/info`).pipe(HttpClientRequest.basicAuth(Username, record.password)),
  ).pipe(
    Effect.map((response) => response.status),
    Effect.provide(FetchHttpClient.layer),
  )

describe("the session record of the running app", () => {
  it.live("exists with mode 0600 while the app runs, reaches the API, and is gone after a clean stop", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { stateHome, recordFile, logFile, app } = yield* stateHomeWithApp

      const running = yield* Effect.gen(function* () {
        const info = yield* fs.stat(recordFile)
        const contents = yield* fs.readFileString(recordFile)
        const record = yield* decodeRecord(contents)
        const status = yield* infoStatus(record)

        return { mode: info.mode & 0o777, contents, record, status }
      }).pipe(Effect.provide(app))

      const recorded = yield* fs.exists(recordFile)
      const sessionFiles = yield* fs.readDirectory(`${stateHome}/efftui/sessions`)
      const written = yield* decodeWritten(running.contents)

      expect(running.mode).toBe(0o600)
      expect(running.record).toMatchObject({
        version: packageJson.version,
        pid: process.pid,
        port: 34_437,
        devtoolsUrl: "ws://localhost:34437",
        log: logFile,
      })
      expect(running.record.apiUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
      expect(written.password).toMatch(/^[A-Za-z0-9_-]{43}$/)
      expect(Redacted.isRedacted(running.record.password)).toBe(true)
      expect(Redacted.value(running.record.password)).toBe(written.password)
      expect(running.status).toBe(503)
      expect(recorded).toBe(false)
      expect(EffectArray.sort(sessionFiles, Order.String)).toEqual(["34437.lock"])

      const log = yield* logOnceItHas(logFile, "Session record removed")

      expect(log).toMatch(/message="Session record written" file=\S+34437\.json port=34437 pid=\d+ id=\S+ apiUrl=http:/)
      expect(
        Array.from(log.matchAll(/Listening on http|Session record written|Session record removed/g), ([line]) => line),
      ).toEqual(["Listening on http", "Session record written", "Session record removed"])
    }),
  )

  it.live("when the session API cannot listen, the app runs without it and logs why", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const port = yield* freePort
      const { recordFile, logFile, app } = yield* stateHomeWithApp

      yield* BunHttpServer.make({ port, hostname: "127.0.0.1" })

      const roots = yield* SpanStore.use((store) => store.tree).pipe(
        Effect.map((tree) => tree.roots),
        Effect.provide(app.pipe(Layer.provide(Layer.succeed(ApiListenPort, port)))),
      )

      const log = yield* logOnceItHas(logFile, "The session API did not start")

      const recorded = yield* fs.exists(recordFile)

      expect(roots).toEqual([])
      expect(recorded).toBe(false)
      expect(log).toMatch(
        /level=ERROR .*message="The session API did not start; API access is unavailable" message="ServeError \(cause: Error: Failed to start server/,
      )
    }),
  )

  it.live("a record naming a live unrelated pid and a closed API is stale and replaced", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { recordFile, logFile, app } = yield* stateHomeWithApp

      const holder = jsonLiteral({
        id: "holder",
        version: "0.0.0",
        pid: 1,
        cwd: "/",
        port: 34_437,
        apiUrl: "http://127.0.0.1:1",
        devtoolsUrl: "ws://localhost:34437",
        password: "holder-password",
        log: "/holder.log",
      })

      yield* fs.makeDirectory(path.dirname(recordFile), { recursive: true })
      yield* fs.writeFileString(recordFile, holder)

      const whileRunning = yield* fs.readFileString(recordFile).pipe(Effect.flatMap(decodeRecord), Effect.provide(app))
      const log = yield* logOnceItHas(logFile, "Session record written")

      const recorded = yield* fs.exists(recordFile)

      expect(whileRunning.id).not.toBe("holder")
      expect(whileRunning).toMatchObject({ pid: process.pid, port: 34_437, log: logFile })
      expect(recorded).toBe(false)
      expect(log).toContain('message="Session record written"')
    }),
  )
})
