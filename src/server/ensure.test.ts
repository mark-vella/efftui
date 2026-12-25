import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import * as String from "effect/String"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"
import * as TestConsole from "effect/testing/TestConsole"

import { BunServices } from "@effect/platform-bun"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { ensureHome } from "@efftui/testing/ensure-session.ts"
import { freePort } from "@efftui/testing/free-port.ts"
import {
  clientOf,
  eventually,
  filesIn,
  listeningPorts,
  openFiles,
  recordFile,
  startStockClient,
  stateFile,
} from "@efftui/testing/serve-process.ts"

import { IngestStatus, IngestUnavailable, InstanceId } from "./Api.ts"
import {
  EfftuiCommand,
  ensureSession,
  ServeFailed,
  SessionChanged,
  SessionStopped,
  SessionTimings,
  StateUnavailable,
  stopSession,
} from "./ensure.ts"
import { isAlive, Pid, ProbeTimeout, readSessionRecord, SessionRecord } from "./record.ts"

const it = testEffect(BunServices.layer)

const processBudget = Duration.toMillis(Duration.seconds(60))

const quick = {
  poll: Duration.millis(25),
  ready: Duration.seconds(15),
  hungAfter: 3,
  stopGrace: Duration.millis(500),
  killWait: Duration.seconds(5),
}

const encodeRecord = Schema.encodeEffect(Schema.fromJsonString(SessionRecord))

const holdPort = (port: number) =>
  Effect.acquireRelease(
    Effect.sync(() => Bun.serve({ port, hostname: "127.0.0.1", fetch: () => new Response("not efftui") })),
    (server) => Effect.promise(() => server.stop(true)),
  )

describe("ensureSession", () => {
  it.live(
    "an unusable serve log is a typed state failure",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const port = yield* freePort
        const { home, within } = yield* ensureHome(port)

        yield* fs.makeDirectory(stateFile(home, "log", "serve.log"), { recursive: true })

        const failure = yield* within(ensureSession(port)).pipe(Effect.flip)

        expect(failure).toBeInstanceOf(StateUnavailable)
        expect(failure).toMatchObject({ port, detail: `open ${stateFile(home, "log", "serve.log")} for append failed` })
      }),
    processBudget,
  )

  for (const { name, command, code } of [
    { name: "missing", command: "/no-such-efftuireview-executable", code: "ENOENT" },
    { name: "invalid", command: "\0", code: "ERR_INVALID_ARG_VALUE" },
  ]) {
    it.live(
      `a ${name} executable preserves its spawn cause and closes the log descriptor`,
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const port = yield* freePort
          const { home, within } = yield* ensureHome(port)

          const failure = yield* within(ensureSession(port).pipe(Effect.provideService(EfftuiCommand, [command]))).pipe(
            Effect.flip,
          )

          expect(failure).toBeInstanceOf(ServeFailed)
          expect(failure).toMatchObject({ command, cause: expect.objectContaining({ code }) })

          const log = yield* fs.realPath(stateFile(home, "log", "serve.log"))

          const openAfterFailure = yield* openFiles(process.pid)
          expect(openAfterFailure).not.toContain(log)

          yield* fs.open(log)

          const openAfterReopening = yield* openFiles(process.pid)
          expect(openAfterReopening).toContain(log)
        }),
      processBudget,
    )
  }

  for (const separator of ["Silent", "Answers"] as const) {
    it.live(
      `timeouts separated by ${separator} keep the original process and session`,
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
          const port = yield* freePort
          const { home, within, spawned } = yield* ensureHome(port)

          const child = yield* spawner.spawn(
            ChildProcess.make(process.execPath, ["--eval", "setInterval(() => {}, 1000)"], {
              stdout: "ignore",
              stderr: "ignore",
              forceKillAfter: "5 seconds",
            }),
          )

          const id = InstanceId.make(`separated-by-${separator}`)
          const calls = yield* Ref.make(0)

          const info = {
            id,
            version: "0.0.0",
            pid: child.pid,
            port,
            apiUrl: "http://127.0.0.1",
            devtoolsUrl: `ws://localhost:${port}`,
            cwd: home,
          }

          const api = yield* Effect.acquireRelease(
            Effect.sync(() =>
              Bun.serve({
                port: 0,
                hostname: "127.0.0.1",
                fetch() {
                  const call = ++calls.ref.current
                  const cycle = separator === "Silent" ? 3 : 2

                  if (call > cycle * 3) {
                    return Response.json({ ...info, ingestStatus: IngestStatus.cases.Listening.make({ port }) })
                  }

                  if (call % cycle === 1) {
                    return new Response(new ReadableStream())
                  }

                  if (separator === "Silent" && call % cycle === 2) {
                    return new Response("unauthorized", { status: 401 })
                  }

                  return Response.json({ ...info, ingestStatus: IngestStatus.cases.Starting.make({ port }) })
                },
              }),
            ),
            (server) => Effect.promise(() => server.stop(true)),
          )

          const record = SessionRecord.make({
            ...info,
            pid: Pid.make(child.pid),
            apiUrl: api.url.origin,
            password: Redacted.make("test"),
            log: stateFile(home, "log", "serve.log"),
          })

          yield* fs.makeDirectory(stateFile(home, "sessions"), { recursive: true })
          const encoded = yield* encodeRecord(record)

          yield* fs.writeFileString(recordFile(home, port), encoded)
          yield* Effect.addFinalizer(() => fs.remove(recordFile(home, port), { force: true }).pipe(Effect.ignore))

          const found = yield* within(ensureSession(port)).pipe(
            Effect.provideService(ProbeTimeout, Duration.millis(100)),
            Effect.provideService(SessionTimings, quick),
          )

          const running = yield* child.isRunning
          const spawnedPids = yield* spawned
          expect(running).toBe(true)
          expect(found.record.id).toBe(id)
          expect(found.record.pid).toBe(Pid.make(child.pid))
          expect(spawnedPids).toEqual([])
        }),
      processBudget,
    )
  }

  it.live(
    "a changed candidate URL resets the timeout sequence for the same id and pid",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const port = yield* freePort
        const { home, within, spawned } = yield* ensureHome(port)

        const child = yield* spawner.spawn(
          ChildProcess.make(process.execPath, ["--eval", "setInterval(() => {}, 1000)"], {
            stdout: "ignore",
            stderr: "ignore",
            forceKillAfter: "5 seconds",
          }),
        )

        const secondProbe = yield* Deferred.make<void>()
        const oldCalls = yield* Ref.make(0)
        const newCalls = yield* Ref.make(0)

        const info = {
          id: InstanceId.make("changing-url"),
          version: "0.0.0",
          pid: child.pid,
          port,
          apiUrl: "http://127.0.0.1",
          devtoolsUrl: `ws://localhost:${port}`,
          cwd: home,
          ingestStatus: IngestStatus.cases.Listening.make({ port }),
        }

        const oldApi = yield* Effect.acquireRelease(
          Effect.sync(() =>
            Bun.serve({
              port: 0,
              hostname: "127.0.0.1",
              fetch() {
                if (++oldCalls.ref.current === 2) {
                  Deferred.doneUnsafe(secondProbe, Effect.void)
                }

                return new Response(new ReadableStream())
              },
            }),
          ),
          (server) => Effect.promise(() => server.stop(true)),
        )

        const newApi = yield* Effect.acquireRelease(
          Effect.sync(() =>
            Bun.serve({
              port: 0,
              hostname: "127.0.0.1",
              fetch() {
                return ++newCalls.ref.current === 1 ? new Response(new ReadableStream()) : Response.json(info)
              },
            }),
          ),
          (server) => Effect.promise(() => server.stop(true)),
        )

        const record = SessionRecord.make({
          ...info,
          pid: Pid.make(child.pid),
          apiUrl: oldApi.url.origin,
          password: Redacted.make("test"),
          log: stateFile(home, "log", "serve.log"),
        })

        const replacement = { ...record, apiUrl: newApi.url.origin }
        const encoded = yield* encodeRecord(record)
        const encodedReplacement = yield* encodeRecord(replacement)

        yield* fs.makeDirectory(stateFile(home, "sessions"), { recursive: true })
        yield* fs.writeFileString(recordFile(home, port), encoded)
        yield* Effect.addFinalizer(() => fs.remove(recordFile(home, port), { force: true }).pipe(Effect.ignore))
        yield* Deferred.await(secondProbe).pipe(
          Effect.andThen(fs.writeFileString(recordFile(home, port), encodedReplacement)),
          Effect.forkScoped,
        )

        const found = yield* within(ensureSession(port)).pipe(
          Effect.provideService(ProbeTimeout, Duration.millis(100)),
          Effect.provideService(SessionTimings, quick),
        )

        const running = yield* child.isRunning
        const spawnedPids = yield* spawned
        expect(running).toBe(true)
        expect(found.record).toEqual(replacement)
        expect(spawnedPids).toEqual([])
      }),
    processBudget,
  )

  it.live(
    "two concurrent calls on an empty port start one serve and return its ready session",
    () =>
      Effect.gen(function* () {
        const port = yield* freePort
        const { within, spawned } = yield* ensureHome(port)

        const [first, second] = yield* within(
          Effect.all([ensureSession(port), ensureSession(port)], { concurrency: "unbounded" }),
        )

        const spawnedPids = yield* spawned
        const ports = yield* listeningPorts(first.record.pid)
        expect(spawnedPids).toEqual([first.record.pid])
        expect(second.record).toEqual(first.record)
        expect(first.info.ingestStatus).toEqual(IngestStatus.cases.Listening.make({ port }))
        expect(ports).toContain(port)
      }),
    processBudget,
  )

  describe.skipIf(process.platform !== "linux")("on Linux", () => {
    it.live(
      "spawns serve with only HOME, the XDG directories, PATH and TMPDIR, so a caller's EFFTUI_PASSWORD never reaches it",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const port = yield* freePort
          const { environment, within } = yield* ensureHome(port)
          const caller = ConfigProvider.fromUnknown({ ...environment, EFFTUI_PASSWORD: "from-the-caller" })

          const session = yield* within(
            ensureSession(port).pipe(Effect.provideService(ConfigProvider.ConfigProvider, caller)),
          )

          const environ = yield* fs.readFileString(`/proc/${session.record.pid}/environ`)

          const names = Array.sort(
            Array.map(
              Array.filter(String.split(environ, "\0"), String.isNonEmpty),
              (entry) => String.split(entry, "=")[0],
            ),
            Order.String,
          )

          expect(names).toEqual(["HOME", "PATH", "TMPDIR", "XDG_CONFIG_HOME", "XDG_STATE_HOME"])
          expect(Redacted.value(session.record.password)).not.toBe("from-the-caller")
        }),
      processBudget,
    )
  })

  it.live(
    "64 simultaneous calls on one port all return one session inside the ready timeout, from one serve",
    () =>
      Effect.gen(function* () {
        const port = yield* freePort
        const { within, spawned } = yield* ensureHome(port)

        const [elapsed, sessions] = yield* within(
          Effect.all(Array.replicate(ensureSession(port), 64), { concurrency: "unbounded" }),
        ).pipe(Effect.timed)

        const ids = Array.dedupe(Array.map(sessions, ({ record }) => record.id))

        const spawnedPids = yield* spawned
        expect(ids).toHaveLength(1)
        expect(spawnedPids).toEqual([sessions[0].record.pid])
        expect(Duration.isLessThan(elapsed, quick.ready)).toBe(true)
      }),
    processBudget,
  )

  it.live(
    "with the port held by a foreign listener it fails with IngestUnavailable, leaving the session up on its API port only",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const port = yield* freePort
        const { home, within } = yield* ensureHome(port)

        yield* holdPort(port)

        const failure = yield* within(ensureSession(port)).pipe(Effect.flip)

        const record = yield* fs
          .readFileString(recordFile(home, port))
          .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(SessionRecord))))

        const apiPort = Number(new URL(record.apiUrl).port)

        const alive = yield* isAlive(record.pid)
        const ports = yield* listeningPorts(record.pid)
        expect(failure).toEqual(IngestUnavailable.make({ port, reason: "AddressInUse" }))
        expect(alive).toBe(true)
        expect(ports).toEqual([apiPort])
      }),
    processBudget,
  )

  it.live(
    "reuses a session another efftui version started and warns on stderr",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const port = yield* freePort
        const { home, within, spawned } = yield* ensureHome(port)
        const id = InstanceId.make("older-session")

        const older = yield* Effect.acquireRelease(
          Effect.sync(() =>
            Bun.serve({
              port: 0,
              hostname: "127.0.0.1",
              fetch: () =>
                Response.json({
                  id,
                  version: "0.0.1-older",
                  pid: process.pid,
                  port,
                  apiUrl: "http://127.0.0.1",
                  devtoolsUrl: `ws://localhost:${port}`,
                  cwd: home,
                  ingestStatus: IngestStatus.cases.Listening.make({ port }),
                }),
            }),
          ),
          (server) => Effect.promise(() => server.stop(true)),
        )

        const record = SessionRecord.make({
          id,
          version: "0.0.1-older",
          pid: Pid.make(process.pid),
          cwd: home,
          port,
          apiUrl: older.url.origin,
          devtoolsUrl: `ws://localhost:${port}`,
          password: Redacted.make("older"),
          log: stateFile(home, "log", "serve.log"),
        })

        yield* fs.makeDirectory(stateFile(home, "sessions"), { recursive: true })
        const encoded = yield* encodeRecord(record)

        yield* fs.writeFileString(recordFile(home, port), encoded)

        const found = yield* within(ensureSession(port))

        const spawnedPids = yield* spawned
        const warnings = yield* TestConsole.errorLines
        expect(found.record).toEqual(record)
        expect(found.info.version).toBe("0.0.1-older")
        expect(spawnedPids).toEqual([])
        expect(warnings).toEqual([
          `efftui: session ${process.pid} runs efftui 0.0.1-older; efftui session restart replaces it`,
        ])

        yield* fs.remove(recordFile(home, port))
      }),
    processBudget,
  )

  it.live(
    "terminates a session whose probes time out three times in a row and starts a fresh one",
    () =>
      Effect.gen(function* () {
        const port = yield* freePort
        const { within, spawned } = yield* ensureHome(port)
        const hung = yield* within(ensureSession(port))

        yield* Effect.sync(() => process.kill(hung.record.pid, "SIGSTOP"))

        const fresh = yield* within(ensureSession(port)).pipe(
          Effect.provideService(ProbeTimeout, Duration.millis(300)),
          Effect.provideService(SessionTimings, quick),
        )

        const hungAlive = yield* isAlive(hung.record.pid)
        const spawnedPids = yield* spawned
        expect(fresh.record.id).not.toBe(hung.record.id)
        expect(fresh.info.ingestStatus).toEqual(IngestStatus.cases.Listening.make({ port }))
        expect(hungAlive).toBe(false)
        expect(spawnedPids).toEqual([hung.record.pid, fresh.record.pid])
      }),
    processBudget,
  )

  it.live(
    "fails with ServeFailed as soon as the serve it started exits with a failure",
    () =>
      Effect.gen(function* () {
        const port = yield* freePort
        const { home, within } = yield* ensureHome(port)

        const failing = ensureSession(port).pipe(
          Effect.provideService(EfftuiCommand, [process.execPath, "--eval", "process.exit(3)"]),
        )

        const [elapsed, failure] = yield* within(failing).pipe(
          Effect.provideService(SessionTimings, { ...quick, ready: Duration.minutes(1) }),
          Effect.flip,
          Effect.timed,
        )

        expect(failure).toEqual(
          ServeFailed.make({
            port,
            exitCode: Option.some(3),
            signal: Option.none(),
            log: stateFile(home, "log", "serve.log"),
          }),
        )
        expect(Duration.isLessThan(elapsed, Duration.seconds(5))).toBe(true)
      }),
    processBudget,
  )
})

describe("stopSession", () => {
  it.live(
    "a record replaced after authorization leaves both processes alive and keeps the replacement",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const port = yield* freePort
        const secondPort = yield* freePort
        const firstHome = yield* ensureHome(port)
        const secondHome = yield* ensureHome(secondPort)
        const first = yield* firstHome.within(ensureSession(port))
        const second = yield* secondHome.within(ensureSession(secondPort))
        const replacement = { ...second.record, port }
        const encoded = yield* encodeRecord(replacement)

        const failure = yield* firstHome
          .within(
            stopSession(port, (record) => {
              expect(record.id).toBe(first.record.id)

              return fs.writeFileString(recordFile(firstHome.home, port), encoded)
            }),
          )
          .pipe(Effect.flip)

        const firstAlive = yield* isAlive(first.record.pid)
        const secondAlive = yield* isAlive(second.record.pid)
        const recorded = yield* firstHome.within(readSessionRecord(port))
        expect(failure).toEqual(SessionChanged.make({ port, id: first.record.id, pid: first.record.pid }))
        expect(firstAlive).toBe(true)
        expect(secondAlive).toBe(true)
        expect(recorded).toEqual(Option.some(replacement))
      }),
    processBudget,
  )

  it.live(
    "stops a session with spans, which exports them and removes its record",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const port = yield* freePort
        const { home, within } = yield* ensureHome(port)
        const session = yield* within(ensureSession(port))
        const client = yield* clientOf(session.record)

        yield* startStockClient(port)
        yield* eventually(
          client.spans
            .list({ query: {} })
            .pipe(Effect.map(({ roots }) => Array.findFirst(roots, (root) => root.name === "fixture.request"))),
        )

        const stopped = yield* within(stopSession(port))
        const exports = yield* filesIn(stateFile(home, "exports"))

        const recordExists = yield* fs.exists(recordFile(home, port))
        const alive = yield* isAlive(session.record.pid)
        expect(stopped).toEqual(
          SessionStopped.cases.Stopped.make({ port, id: session.record.id, pid: session.record.pid, forced: false }),
        )
        expect(recordExists).toBe(false)
        expect(alive).toBe(false)
        expect(exports).toHaveLength(1)
        const exported = yield* fs.readFileString(exports[0]!)
        expect(exported).toContain("fixture.request")
      }),
    processBudget,
  )

  it.live(
    "kills a session that outlives SIGTERM for the grace period, then removes its record",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const port = yield* freePort
        const { home, within } = yield* ensureHome(port)
        const session = yield* within(ensureSession(port))

        yield* Effect.sync(() => process.kill(session.record.pid, "SIGSTOP"))

        const stopped = yield* within(stopSession(port)).pipe(
          Effect.provideService(ProbeTimeout, Duration.millis(300)),
          Effect.provideService(SessionTimings, quick),
        )

        const alive = yield* isAlive(session.record.pid)
        const recordExists = yield* fs.exists(recordFile(home, port))
        expect(stopped).toEqual(
          SessionStopped.cases.Stopped.make({ port, id: session.record.id, pid: session.record.pid, forced: true }),
        )
        expect(alive).toBe(false)
        expect(recordExists).toBe(false)
      }),
    processBudget,
  )

  it.live(
    "removes a record whose API does not answer and signals nothing",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const port = yield* freePort
        const { home, within } = yield* ensureHome(port)

        const stale = SessionRecord.make({
          id: InstanceId.make("gone"),
          version: "0.0.0",
          pid: Pid.make(process.pid),
          cwd: home,
          port,
          apiUrl: "http://127.0.0.1:9",
          devtoolsUrl: `ws://localhost:${port}`,
          password: Redacted.make("gone"),
          log: stateFile(home, "log", "serve.log"),
        })

        yield* fs.makeDirectory(stateFile(home, "sessions"), { recursive: true })
        const encoded = yield* encodeRecord(stale)

        yield* fs.writeFileString(recordFile(home, port), encoded)

        const stopped = yield* within(stopSession(port))

        const recordExists = yield* fs.exists(recordFile(home, port))
        const alive = yield* isAlive(Pid.make(process.pid))
        expect(stopped).toEqual(SessionStopped.cases.NotRunning.make({ port }))
        expect(recordExists).toBe(false)
        expect(alive).toBe(true)
      }),
    processBudget,
  )
})
