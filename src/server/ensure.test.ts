import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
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
import * as ServeProcess from "@efftui/testing/serve-process.ts"

import * as Api from "./Api.ts"
import * as Ensure from "./ensure.ts"
import * as SessionRecord from "./record.ts"

const it = testEffect(BunServices.layer)

const processBudget = Duration.toMillis(Duration.seconds(60))

const quick = {
  poll: Duration.millis(25),
  ready: Duration.seconds(15),
  hungAfter: 3,
  stopGrace: Duration.millis(500),
  killWait: Duration.seconds(5),
}

const encodeRecord = Schema.encodeEffect(Schema.fromJsonString(SessionRecord.SessionRecord))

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

        yield* fs.makeDirectory(ServeProcess.stateFile(home, "log", "serve.log"), { recursive: true })

        const failure = yield* within(Ensure.ensureSession(port)).pipe(Effect.flip)

        expect(failure).toBeInstanceOf(Ensure.StateUnavailable)
        expect(failure).toMatchObject({
          port,
          detail: `open ${ServeProcess.stateFile(home, "log", "serve.log")} for append failed`,
        })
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

          const failure = yield* within(
            Ensure.ensureSession(port).pipe(Effect.provideService(Ensure.EfftuiCommand, [command])),
          ).pipe(Effect.flip)

          expect(failure).toBeInstanceOf(Ensure.ServeFailed)
          expect(failure).toMatchObject({ command, cause: expect.objectContaining({ code }) })

          const log = yield* fs.realPath(ServeProcess.stateFile(home, "log", "serve.log"))

          const openAfterFailure = yield* ServeProcess.openFiles(process.pid)
          expect(openAfterFailure).not.toContain(log)

          yield* fs.open(log)

          const openAfterReopening = yield* ServeProcess.openFiles(process.pid)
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

          const id = Api.InstanceId.make(`separated-by-${separator}`)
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
                    return Response.json({ ...info, ingestStatus: Api.IngestStatus.cases.Listening.make({ port }) })
                  }

                  if (call % cycle === 1) {
                    return new Response(new ReadableStream())
                  }

                  if (separator === "Silent" && call % cycle === 2) {
                    return new Response("unauthorized", { status: 401 })
                  }

                  return Response.json({ ...info, ingestStatus: Api.IngestStatus.cases.Starting.make({ port }) })
                },
              }),
            ),
            (server) => Effect.promise(() => server.stop(true)),
          )

          const record = SessionRecord.SessionRecord.make({
            ...info,
            pid: SessionRecord.Pid.make(child.pid),
            apiUrl: api.url.origin,
            password: Redacted.make("test"),
            log: ServeProcess.stateFile(home, "log", "serve.log"),
          })

          yield* fs.makeDirectory(ServeProcess.stateFile(home, "sessions"), { recursive: true })
          const encoded = yield* encodeRecord(record)

          yield* fs.writeFileString(ServeProcess.recordFile(home, port), encoded)
          yield* Effect.addFinalizer(() =>
            fs.remove(ServeProcess.recordFile(home, port), { force: true }).pipe(Effect.ignore),
          )

          const found = yield* within(Ensure.ensureSession(port)).pipe(
            Effect.provideService(SessionRecord.ProbeTimeout, Duration.millis(100)),
            Effect.provideService(Ensure.SessionTimings, quick),
          )

          const running = yield* child.isRunning
          const spawnedPids = yield* spawned
          expect(running).toBe(true)
          expect(found.record.id).toBe(id)
          expect(found.record.pid).toBe(SessionRecord.Pid.make(child.pid))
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
          id: Api.InstanceId.make("changing-url"),
          version: "0.0.0",
          pid: child.pid,
          port,
          apiUrl: "http://127.0.0.1",
          devtoolsUrl: `ws://localhost:${port}`,
          cwd: home,
          ingestStatus: Api.IngestStatus.cases.Listening.make({ port }),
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

        const record = SessionRecord.SessionRecord.make({
          ...info,
          pid: SessionRecord.Pid.make(child.pid),
          apiUrl: oldApi.url.origin,
          password: Redacted.make("test"),
          log: ServeProcess.stateFile(home, "log", "serve.log"),
        })

        const replacement = { ...record, apiUrl: newApi.url.origin }
        const encoded = yield* encodeRecord(record)
        const encodedReplacement = yield* encodeRecord(replacement)

        yield* fs.makeDirectory(ServeProcess.stateFile(home, "sessions"), { recursive: true })
        yield* fs.writeFileString(ServeProcess.recordFile(home, port), encoded)
        yield* Effect.addFinalizer(() =>
          fs.remove(ServeProcess.recordFile(home, port), { force: true }).pipe(Effect.ignore),
        )
        yield* Deferred.await(secondProbe).pipe(
          Effect.andThen(fs.writeFileString(ServeProcess.recordFile(home, port), encodedReplacement)),
          Effect.forkScoped,
        )

        const found = yield* within(Ensure.ensureSession(port)).pipe(
          Effect.provideService(SessionRecord.ProbeTimeout, Duration.millis(100)),
          Effect.provideService(Ensure.SessionTimings, quick),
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
          Effect.all([Ensure.ensureSession(port), Ensure.ensureSession(port)], { concurrency: "unbounded" }),
        )

        const spawnedPids = yield* spawned
        const ports = yield* ServeProcess.listeningPorts(first.record.pid)
        expect(spawnedPids).toEqual([first.record.pid])
        expect(second.record).toEqual(first.record)
        expect(first.info.ingestStatus).toEqual(Api.IngestStatus.cases.Listening.make({ port }))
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
            Ensure.ensureSession(port).pipe(Effect.provideService(ConfigProvider.ConfigProvider, caller)),
          )

          const environ = yield* fs.readFileString(`/proc/${session.record.pid}/environ`)

          const names = Function.pipe(
            environ,
            String.split("\0"),
            Array.filter(String.isNonEmpty),
            Array.map((entry) => String.split(entry, "=")[0]),
          )

          expect(Array.sort(names, Order.String)).toEqual([
            "HOME",
            "PATH",
            "TMPDIR",
            "XDG_CONFIG_HOME",
            "XDG_STATE_HOME",
          ])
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
          Effect.all(Array.replicate(Ensure.ensureSession(port), 64), { concurrency: "unbounded" }),
        ).pipe(Effect.timed)

        const ids = Function.pipe(
          sessions,
          Array.map((session) => session.record.id),
          Array.dedupe,
        )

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

        const failure = yield* within(Ensure.ensureSession(port)).pipe(Effect.flip)

        const record = yield* fs
          .readFileString(ServeProcess.recordFile(home, port))
          .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(SessionRecord.SessionRecord))))

        const apiPort = Number(new URL(record.apiUrl).port)

        const alive = yield* SessionRecord.isAlive(record.pid)
        const ports = yield* ServeProcess.listeningPorts(record.pid)
        expect(failure).toEqual(Api.IngestUnavailable.make({ port, reason: "AddressInUse" }))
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
        const id = Api.InstanceId.make("older-session")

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
                  ingestStatus: Api.IngestStatus.cases.Listening.make({ port }),
                }),
            }),
          ),
          (server) => Effect.promise(() => server.stop(true)),
        )

        const record = SessionRecord.SessionRecord.make({
          id,
          version: "0.0.1-older",
          pid: SessionRecord.Pid.make(process.pid),
          cwd: home,
          port,
          apiUrl: older.url.origin,
          devtoolsUrl: `ws://localhost:${port}`,
          password: Redacted.make("older"),
          log: ServeProcess.stateFile(home, "log", "serve.log"),
        })

        yield* fs.makeDirectory(ServeProcess.stateFile(home, "sessions"), { recursive: true })
        const encoded = yield* encodeRecord(record)

        yield* fs.writeFileString(ServeProcess.recordFile(home, port), encoded)

        const found = yield* within(Ensure.ensureSession(port))

        const spawnedPids = yield* spawned
        const warnings = yield* TestConsole.errorLines
        expect(found.record).toEqual(record)
        expect(found.info.version).toBe("0.0.1-older")
        expect(spawnedPids).toEqual([])
        expect(warnings).toEqual([
          `efftui: session ${process.pid} runs efftui 0.0.1-older; efftui session restart replaces it`,
        ])

        yield* fs.remove(ServeProcess.recordFile(home, port))
      }),
    processBudget,
  )

  it.live(
    "terminates a session whose probes time out three times in a row and starts a fresh one",
    () =>
      Effect.gen(function* () {
        const port = yield* freePort
        const { within, spawned } = yield* ensureHome(port)
        const hung = yield* within(Ensure.ensureSession(port))

        yield* Effect.sync(() => process.kill(hung.record.pid, "SIGSTOP"))

        const fresh = yield* within(Ensure.ensureSession(port)).pipe(
          Effect.provideService(SessionRecord.ProbeTimeout, Duration.millis(300)),
          Effect.provideService(Ensure.SessionTimings, quick),
        )

        const hungAlive = yield* SessionRecord.isAlive(hung.record.pid)
        const spawnedPids = yield* spawned
        expect(fresh.record.id).not.toBe(hung.record.id)
        expect(fresh.info.ingestStatus).toEqual(Api.IngestStatus.cases.Listening.make({ port }))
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

        const failing = Ensure.ensureSession(port).pipe(
          Effect.provideService(Ensure.EfftuiCommand, [process.execPath, "--eval", "process.exit(3)"]),
        )

        const [elapsed, failure] = yield* within(failing).pipe(
          Effect.provideService(Ensure.SessionTimings, { ...quick, ready: Duration.minutes(1) }),
          Effect.flip,
          Effect.timed,
        )

        expect(failure).toEqual(
          Ensure.ServeFailed.make({
            port,
            exitCode: Option.some(3),
            signal: Option.none(),
            log: ServeProcess.stateFile(home, "log", "serve.log"),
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
        const first = yield* firstHome.within(Ensure.ensureSession(port))
        const second = yield* secondHome.within(Ensure.ensureSession(secondPort))
        const replacement = { ...second.record, port }
        const encoded = yield* encodeRecord(replacement)

        const failure = yield* firstHome
          .within(
            Ensure.stopSession(port, (record) => {
              expect(record.id).toBe(first.record.id)

              return fs.writeFileString(ServeProcess.recordFile(firstHome.home, port), encoded)
            }),
          )
          .pipe(Effect.flip)

        const firstAlive = yield* SessionRecord.isAlive(first.record.pid)
        const secondAlive = yield* SessionRecord.isAlive(second.record.pid)
        const maybeRecord = yield* firstHome.within(SessionRecord.readSessionRecord(port))
        expect(failure).toEqual(Ensure.SessionChanged.make({ port, id: first.record.id, pid: first.record.pid }))
        expect(firstAlive).toBe(true)
        expect(secondAlive).toBe(true)
        expect(maybeRecord).toEqual(Option.some(replacement))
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
        const session = yield* within(Ensure.ensureSession(port))
        const client = yield* ServeProcess.clientOf(session.record)

        yield* ServeProcess.startStockClient(port)
        yield* ServeProcess.eventually(
          client.spans
            .list({ query: {} })
            .pipe(Effect.map((page) => Array.findFirst(page.roots, (root) => root.name === "fixture.request"))),
        )

        const stopped = yield* within(Ensure.stopSession(port))
        const exports = yield* ServeProcess.filesIn(ServeProcess.stateFile(home, "exports"))

        const recordExists = yield* fs.exists(ServeProcess.recordFile(home, port))
        const alive = yield* SessionRecord.isAlive(session.record.pid)
        expect(stopped).toEqual(
          Ensure.SessionStopped.cases.Stopped.make({
            port,
            id: session.record.id,
            pid: session.record.pid,
            forced: false,
          }),
        )
        expect(recordExists).toBe(false)
        expect(alive).toBe(false)
        expect(exports).toHaveLength(1)
        const exportFile = yield* Array.head(exports).pipe(Effect.fromOption)
        const exported = yield* fs.readFileString(exportFile)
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
        const session = yield* within(Ensure.ensureSession(port))

        yield* Effect.sync(() => process.kill(session.record.pid, "SIGSTOP"))

        const stopped = yield* within(Ensure.stopSession(port)).pipe(
          Effect.provideService(SessionRecord.ProbeTimeout, Duration.millis(300)),
          Effect.provideService(Ensure.SessionTimings, quick),
        )

        const alive = yield* SessionRecord.isAlive(session.record.pid)
        const recordExists = yield* fs.exists(ServeProcess.recordFile(home, port))
        expect(stopped).toEqual(
          Ensure.SessionStopped.cases.Stopped.make({
            port,
            id: session.record.id,
            pid: session.record.pid,
            forced: true,
          }),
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

        const stale = SessionRecord.SessionRecord.make({
          id: Api.InstanceId.make("gone"),
          version: "0.0.0",
          pid: SessionRecord.Pid.make(process.pid),
          cwd: home,
          port,
          apiUrl: "http://127.0.0.1:9",
          devtoolsUrl: `ws://localhost:${port}`,
          password: Redacted.make("gone"),
          log: ServeProcess.stateFile(home, "log", "serve.log"),
        })

        yield* fs.makeDirectory(ServeProcess.stateFile(home, "sessions"), { recursive: true })
        const encoded = yield* encodeRecord(stale)

        yield* fs.writeFileString(ServeProcess.recordFile(home, port), encoded)

        const stopped = yield* within(Ensure.stopSession(port))

        const recordExists = yield* fs.exists(ServeProcess.recordFile(home, port))
        const alive = yield* SessionRecord.isAlive(SessionRecord.Pid.make(process.pid))
        expect(stopped).toEqual(Ensure.SessionStopped.cases.NotRunning.make({ port }))
        expect(recordExists).toBe(false)
        expect(alive).toBe(true)
      }),
    processBudget,
  )
})
