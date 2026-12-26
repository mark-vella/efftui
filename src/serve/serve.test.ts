import { expect } from "bun:test"
import * as Array from "effect/Array"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Path from "effect/Path"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as String from "effect/String"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { BunServices } from "@effect/platform-bun"
import { ClientId } from "@efftui/devtools/domain.ts"
import { compileCommand } from "@efftui/release/compile.ts"
import { hostTarget } from "@efftui/release/targets.ts"
import * as Api from "@efftui/server/Api.ts"
import { Pid, SessionRecord } from "@efftui/server/record.ts"
import { SessionFile } from "@efftui/session/SessionExport.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { freePort } from "@efftui/testing/free-port.ts"
import * as ServeProcess from "@efftui/testing/serve-process.ts"

const it = testEffect(BunServices.layer)

const processBudget = Duration.toMillis(Duration.seconds(30))

const exited = ChildProcessSpawner.ExitCode(0)

const decodeExport = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(SessionFile)))

const endedSpanNamed = (client: Effect.Success<ReturnType<typeof ServeProcess.clientOf>>, name: string) =>
  ServeProcess.eventually(
    client.spans
      .list({ query: {} })
      .pipe(Effect.map((page) => Array.findFirst(page.roots, (root) => root.name === name && root.trace.ended > 0))),
  )

const compiledEfftui = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "efftui-binary-" })
  const binary = `${directory}/efftui`
  const [, entry = ""] = ServeProcess.efftuiFromSource

  const target = yield* Effect.fromOption(hostTarget({ platform: process.platform, arch: process.arch }))

  const exitCode = yield* spawner.exitCode(
    compileCommand({ cwd: path.resolve(), entry, target, outfile: binary, metafile: `${directory}/metafile.json` }),
  )

  expect(exitCode).toBe(exited)

  return [binary]
})

const alterAtPublication = Effect.fnUntraced(function* (
  record: { readonly home: string; readonly port: number },
  change: "removed" | "id" | "pid" | "apiUrl",
) {
  const { home, port } = record
  const fs = yield* FileSystem.FileSystem
  const directory = ServeProcess.stateFile(home, "sessions")
  const file = ServeProcess.recordFile(home, port)
  const armed = yield* Deferred.make<void>()

  yield* fs.makeDirectory(directory, { recursive: true })

  const watched = fs.watch(directory, { onReady: () => Deferred.doneUnsafe(armed, Effect.void) })

  const changed = yield* watched.pipe(
    Stream.filter((event) => event.path === `${port}.json`),
    Stream.take(1),
    Stream.mapEffect(
      Effect.fnUntraced(function* () {
        const published = yield* fs
          .readFileString(file)
          .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(SessionRecord))))

        if (change === "removed") {
          yield* fs.remove(file)

          return Option.none<string>()
        }

        const replacement = Match.value(change).pipe(
          Match.when("id", () => ({ ...published, id: Api.InstanceId.make("other-session") })),
          Match.when("pid", () => ({ ...published, pid: Pid.make(process.pid) })),
          Match.when("apiUrl", () => ({ ...published, apiUrl: "http://127.0.0.1:1" })),
          Match.exhaustive,
        )

        const json = yield* Function.pipe(replacement, Schema.encodeEffect(Schema.fromJsonString(SessionRecord)))

        yield* fs.writeFileString(`${file}.next`, json)
        yield* fs.rename(`${file}.next`, file)

        return Option.some(json)
      }),
    ),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.forkScoped({ startImmediately: true }),
  )

  yield* Deferred.await(armed)

  return changed
})

it.live(
  "the compiled binary, with stdin closed, serves a stock DevTools client's spans and metrics",
  () =>
    Effect.gen(function* () {
      const home = yield* ServeProcess.throwawayHome
      const environment = yield* ServeProcess.environmentIn(home)
      const port = yield* freePort
      const efftui = yield* compiledEfftui

      yield* ServeProcess.startServe(environment, ["--port", `${port}`], efftui)

      const record = yield* ServeProcess.awaitRecord(home, port)
      const client = yield* ServeProcess.clientOf(record)

      yield* ServeProcess.startStockClient(port)

      const span = yield* endedSpanNamed(client, "fixture.request")

      const counter = yield* ServeProcess.eventually(
        client.metrics
          .current({ query: {} })
          .pipe(
            Effect.map((polled) =>
              Array.findFirst(
                "views" in polled.frame ? polled.frame.views : [],
                (view) => view.id === "fixture.requests",
              ),
            ),
          ),
      )

      const info = yield* client.session.info()
      expect({ name: span.name, clientId: span.clientId, trace: span.trace }).toEqual({
        name: "fixture.request",
        clientId: ClientId.make(1),
        trace: { reported: 1, running: 0, lastSeen: 0, ended: 1, failed: 0 },
      })
      expect({ type: counter.type, headline: counter.headline }).toEqual({ type: "Counter", headline: "3" })
      expect(info).toMatchObject({
        pid: record.pid,
        port,
        ingestStatus: Api.IngestStatus.cases.Listening.make({ port }),
      })
    }),
  processBudget,
)

it.live(
  "with its port held by another program it stays up with ingest Failed, binds no other DevTools port, and start binds once the port is free",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const home = yield* ServeProcess.throwawayHome
      const environment = yield* ServeProcess.environmentIn(home)
      const port = yield* freePort

      const foreign = yield* Effect.acquireRelease(
        Effect.sync(() => Bun.serve({ port, hostname: "127.0.0.1", fetch: () => new Response("not efftui") })),
        (server) => Effect.promise(() => server.stop(true)),
      )

      const { handle } = yield* ServeProcess.startServe(environment, ["--port", `${port}`])
      const record = yield* ServeProcess.awaitRecord(home, port)
      const client = yield* ServeProcess.clientOf(record)
      const apiPort = Number(new URL(record.apiUrl).port)

      const notReady = yield* client.session.info().pipe(Effect.flip)

      const running = yield* handle.isRunning
      const portsWhileHeld = yield* ServeProcess.listeningPorts(handle.pid)
      expect(notReady).toBeInstanceOf(Api.SessionNotReady)
      expect(notReady).toMatchObject({
        info: { pid: record.pid, ingestStatus: Api.IngestStatus.cases.Failed.make({ port, reason: "AddressInUse" }) },
      })
      expect(running).toBe(true)
      expect(portsWhileHeld).toEqual([apiPort])

      yield* Effect.promise(() => foreign.stop(true))

      const started = yield* client.writes.startServer({
        headers: { [Api.ConsumerHeader]: { kind: "agent", name: "retry" } },
      })

      const portsOnceFree = yield* ServeProcess.listeningPorts(handle.pid)
      expect(started.ingestStatus).toEqual(Api.IngestStatus.cases.Listening.make({ port }))
      expect(portsOnceFree).toEqual(Array.sort([apiPort, port], Order.Number))

      yield* handle.kill({ killSignal: "SIGTERM" })
      const exitCode = yield* handle.exitCode
      expect(exitCode).toBe(exited)

      const log = yield* fs.readFileString(ServeProcess.stateFile(home, "log", "serve.log"))

      const starting = Function.pipe(
        log,
        String.split("\n"),
        Array.filter((line) => line.includes('message="DevTools server starting"')),
      )

      const listening = Function.pipe(
        log,
        String.split("\n"),
        Array.filter((line) => line.includes('message="DevTools server listening"')),
      )

      expect(starting).toHaveLength(2)
      expect(starting[0]).toContain("session.consumer=tui:serve")
      expect(starting[1]).toContain("session.consumer=agent:retry")
      expect(listening).toHaveLength(1)
      expect(listening[0]).toContain("session.consumer=agent:retry")
    }),
  processBudget,
)

for (const change of ["replaced", "removed"] as const) {
  it.live(
    `exits 0 within 10 s once its record is ${change}, and leaves what is there in place`,
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* ServeProcess.throwawayHome
        const environment = yield* ServeProcess.environmentIn(home)
        const port = yield* freePort
        const file = ServeProcess.recordFile(home, port)

        const { handle } = yield* ServeProcess.startServe(environment, ["--port", `${port}`])
        const record = yield* ServeProcess.awaitRecord(home, port)

        yield* ServeProcess.awaitListening(record)

        const replacement = yield* fs
          .readFileString(file)
          .pipe(Effect.map(String.replace(record.id, "another-session")))

        if (change === "replaced") {
          yield* fs.writeFileString(`${file}.next`, replacement)
          yield* fs.rename(`${file}.next`, file)
        } else {
          yield* fs.remove(file)
        }

        const exitCode = yield* handle.exitCode.pipe(Effect.timeout(Duration.seconds(10)))
        const maybeRecord = yield* fs.readFileString(file).pipe(Effect.option)

        const log = yield* fs.readFileString(ServeProcess.stateFile(home, "log", "serve.log"))
        expect(exitCode).toBe(exited)
        expect(maybeRecord).toEqual(change === "replaced" ? Option.some(replacement) : Option.none())
        expect(log).toContain(
          'message="efftui serve is stopping because its session record could not be read or no longer names this session"',
        )
      }),
    processBudget,
  )
}

for (const change of ["removed", "id", "pid", "apiUrl"] as const) {
  it.live(
    `an immediate post-publication ${change} change stops the owner cleanly within 10 s`,
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* ServeProcess.throwawayHome
        const environment = yield* ServeProcess.environmentIn(home)
        const port = yield* freePort
        const changed = yield* alterAtPublication({ home, port }, change)
        const { handle, printed } = yield* ServeProcess.startServe(environment, ["--port", `${port}`])
        const maybeReplacement = yield* Fiber.join(changed)

        const exitCode = yield* handle.exitCode.pipe(Effect.timeout(Duration.seconds(10)))
        const output = yield* printed
        const maybeRecord = yield* fs.readFileString(ServeProcess.recordFile(home, port)).pipe(Effect.option)
        expect(exitCode).toBe(exited)
        expect(output).toEqual({ stdout: "", stderr: "" })
        expect(maybeRecord).toEqual(maybeReplacement)
        const log = yield* fs.readFileString(ServeProcess.stateFile(home, "log", "serve.log"))

        expect(log).toContain('message="Session record written"')
        expect(log).toContain(
          'message="efftui serve is stopping because its session record could not be read or no longer names this session"',
        )
      }),
    processBudget,
  )
}

it.live(
  "on SIGTERM with spans it writes one export, removes its record and exits 0, printing nothing",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const home = yield* ServeProcess.throwawayHome
      const environment = yield* ServeProcess.environmentIn(home)
      const port = yield* freePort

      const { handle, printed } = yield* ServeProcess.startServe(environment, ["--port", `${port}`])
      const record = yield* ServeProcess.awaitRecord(home, port)
      const client = yield* ServeProcess.clientOf(record)

      yield* ServeProcess.startStockClient(port)

      const span = yield* endedSpanNamed(client, "fixture.request")

      yield* handle.kill({ killSignal: "SIGTERM" })

      const exitCode = yield* handle.exitCode
      const exports = yield* ServeProcess.filesIn(ServeProcess.stateFile(home, "exports"))

      const exported = yield* Effect.forEach(
        exports,
        (file) => fs.readFileString(file).pipe(Effect.flatMap(decodeExport)),
        { concurrency: 1 },
      )

      const recordExists = yield* fs.exists(ServeProcess.recordFile(home, port))
      const output = yield* printed
      expect({ exitCode, printed: output }).toEqual({ exitCode: exited, printed: { stdout: "", stderr: "" } })
      expect(Array.map(exported, (file) => Array.map(file.spans, (entry) => entry.span.spanId))).toEqual([
        [span.spanId],
      ])
      expect(recordExists).toBe(false)
      const log = yield* fs.readFileString(ServeProcess.stateFile(home, "log", "serve.log"))
      const exportFile = yield* Array.head(exports).pipe(Effect.fromOption)

      expect(log).toContain(
        `session.write=ExportSession session.consumer=tui:serve session.revision=2 file=${exportFile} spans=1`,
      )

      for (const status of ["starting", "listening"]) {
        const maybeLine = Function.pipe(
          log,
          String.split("\n"),
          Array.findFirst((candidate) => candidate.includes(`message="DevTools server ${status}"`)),
        )

        expect(Option.getOrNull(maybeLine)).toContain("session.consumer=tui:serve")
      }
    }),
  processBudget,
)

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  it.live(
    `on ${signal} with spans and unwritable export storage it reports failure and closes its resources`,
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* ServeProcess.throwawayHome
        const environment = yield* ServeProcess.environmentIn(home)
        const port = yield* freePort
        const exports = ServeProcess.stateFile(home, "exports")
        const { handle, printed } = yield* ServeProcess.startServe(environment, ["--port", `${port}`])
        const record = yield* ServeProcess.awaitRecord(home, port)
        const client = yield* ServeProcess.clientOf(record)

        yield* ServeProcess.startStockClient(port)
        yield* endedSpanNamed(client, "fixture.request")
        yield* fs.makeDirectory(exports, { recursive: true, mode: 0o500 })
        yield* fs.chmod(exports, 0o500)
        yield* Effect.addFinalizer(() => fs.chmod(exports, 0o700).pipe(Effect.ignore))
        yield* handle.kill({ killSignal: signal })

        const exitCode = yield* handle.exitCode
        expect(exitCode).toBe(ChildProcessSpawner.ExitCode(1))
        const { stderr } = yield* printed

        const exportFiles = yield* ServeProcess.filesIn(exports)
        const recordExists = yield* fs.exists(ServeProcess.recordFile(home, port))
        const ports = yield* ServeProcess.listeningPorts(handle.pid)
        const unreachable = yield* client.session.info().pipe(Effect.isFailure)
        expect(stderr).toContain("Serve.StopFailed: efftui serve could not export its spans on stop:")
        expect(stderr).toContain(
          "Earlier exports are unchanged. Check $XDG_STATE_HOME/efftui/exports (default ~/.local/state/efftui/exports) for retained data",
        )
        expect(exportFiles).toEqual([])
        expect(recordExists).toBe(false)
        expect(ports).toEqual([])
        expect(unreachable).toBe(true)
      }),
    processBudget,
  )
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  it.live(
    `on ${signal} without spans it writes no export, removes its record and exits 0`,
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* ServeProcess.throwawayHome
        const environment = yield* ServeProcess.environmentIn(home)
        const port = yield* freePort

        const { handle } = yield* ServeProcess.startServe(environment, ["--port", `${port}`])

        const record = yield* ServeProcess.awaitRecord(home, port)

        yield* ServeProcess.awaitListening(record)
        yield* handle.kill({ killSignal: signal })

        const exit = yield* Effect.exit(handle.exitCode)
        const exportFiles = yield* ServeProcess.filesIn(ServeProcess.stateFile(home, "exports"))
        const recordExists = yield* fs.exists(ServeProcess.recordFile(home, port))
        expect(exit).toEqual(Exit.succeed(exited))
        expect(exportFiles).toEqual([])
        expect(recordExists).toBe(false)
      }),
    processBudget,
  )
}

it.live(
  "a second serve on a port an efftui session holds exits 0 as its guest and leaves its record untouched",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const home = yield* ServeProcess.throwawayHome
      const environment = yield* ServeProcess.environmentIn(home)
      const port = yield* freePort

      const first = yield* ServeProcess.startServe(environment, ["--port", `${port}`])
      const record = yield* ServeProcess.awaitRecord(home, port)

      yield* ServeProcess.awaitListening(record)

      const published = yield* fs.readFileString(ServeProcess.recordFile(home, port))

      const second = yield* ServeProcess.startServe(environment, ["--port", `${port}`])

      const exitCode = yield* second.handle.exitCode.pipe(Effect.timeout(Duration.seconds(15)))
      const info = yield* ServeProcess.clientOf(record).pipe(Effect.flatMap((client) => client.session.info()))

      const recorded = yield* fs.readFileString(ServeProcess.recordFile(home, port))
      const firstRunning = yield* first.handle.isRunning
      const log = yield* fs.readFileString(ServeProcess.stateFile(home, "log", "serve.log"))
      const output = yield* second.printed
      expect({ exitCode, printed: output }).toEqual({
        exitCode: exited,
        printed: { stdout: "", stderr: "" },
      })
      expect(recorded).toBe(published)
      expect(firstRunning).toBe(true)
      expect({ id: info.id, pid: info.pid }).toEqual({ id: record.id, pid: record.pid })
      expect(log).toContain(
        `message="Another efftui session serves this port; exiting as its guest" port=${port} holderPid=${record.pid}`,
      )
    }),
  processBudget,
)

for (const stale of [
  "dead pid",
  "live pid with closed API",
  "live pid with 401",
  "mismatched id",
  "mismatched pid",
] as const) {
  it.live(
    `takes over a stale record with ${stale}`,
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const home = yield* ServeProcess.throwawayHome
        const environment = yield* ServeProcess.environmentIn(home)
        const port = yield* freePort
        const closedPort = yield* freePort
        const dead = yield* spawner.spawn(ChildProcess.make("true", { forceKillAfter: "5 seconds" }))

        yield* dead.exitCode

        const pid = stale === "dead pid" ? dead.pid : process.pid

        const responder = yield* Effect.acquireRelease(
          Effect.sync(() =>
            Bun.serve({
              port: 0,
              hostname: "127.0.0.1",
              fetch: () =>
                stale === "live pid with 401"
                  ? new Response("Unauthorized", { status: 401 })
                  : Response.json({
                      id: stale === "mismatched id" ? "other" : "stale",
                      pid: stale === "mismatched pid" ? 1 : pid,
                      version: "0.0.0",
                      cwd: "/",
                      port,
                      apiUrl: "http://127.0.0.1:1",
                      devtoolsUrl: `ws://localhost:${port}`,
                      ingestStatus: Api.IngestStatus.cases.Listening.make({ port }),
                    }),
            }),
          ),
          (server) => Effect.promise(() => server.stop(true)),
        )

        const apiUrl =
          stale === "dead pid" || stale === "live pid with closed API"
            ? `http://127.0.0.1:${closedPort}`
            : responder.url.origin

        const staleRecord = yield* Function.pipe(
          {
            id: "stale",
            version: "0.0.0",
            pid,
            cwd: "/",
            port,
            apiUrl,
            devtoolsUrl: `ws://localhost:${port}`,
            password: "unknown",
            log: "/nowhere",
          },
          Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown)),
        )

        yield* fs.makeDirectory(ServeProcess.stateFile(home, "sessions"), { recursive: true })
        yield* fs.writeFileString(ServeProcess.recordFile(home, port), staleRecord)

        const { handle } = yield* ServeProcess.startServe(environment, ["--port", `${port}`])

        const record = yield* ServeProcess.eventually(
          ServeProcess.awaitRecord(home, port).pipe(
            Effect.map((candidate) => (candidate.pid === Number(handle.pid) ? Option.some(candidate) : Option.none())),
          ),
        )

        yield* ServeProcess.awaitListening(record)
        yield* handle.kill({ killSignal: "SIGTERM" })

        const exitCode = yield* handle.exitCode
        const recordExists = yield* fs.exists(ServeProcess.recordFile(home, port))
        expect(exitCode).toBe(exited)
        expect(recordExists).toBe(false)
      }),
    processBudget,
  )
}

it.live(
  "--agent-control turns agent debugger control on at start, attributed to tui:serve in serve.log",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const home = yield* ServeProcess.throwawayHome
      const environment = yield* ServeProcess.environmentIn(home)
      const port = yield* freePort

      yield* ServeProcess.startServe(environment, ["--port", `${port}`, "--agent-control"])

      const record = yield* ServeProcess.awaitRecord(home, port)
      const client = yield* ServeProcess.clientOf(record)
      const status = yield* client.debugger.status({ headers: {} })

      const turnedOn = yield* ServeProcess.eventually(
        fs
          .readFileString(ServeProcess.stateFile(home, "log", "serve.log"))
          .pipe(
            Effect.map(String.split("\n")),
            Effect.map(Array.findFirst((line) => line.includes("Agent debugger control turned on"))),
          ),
      )

      expect(status.agentControl).toBe(true)
      expect(turnedOn).toContain("debugger.consumer=tui:serve")
    }),
  processBudget,
)

it.live(
  "a tui:efftui agent control claim over HTTP with no event stream open under it is a warning in serve.log",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const home = yield* ServeProcess.throwawayHome
      const environment = yield* ServeProcess.environmentIn(home)
      const port = yield* freePort

      yield* ServeProcess.startServe(environment, ["--port", `${port}`])

      const record = yield* ServeProcess.awaitRecord(home, port)
      const client = yield* ServeProcess.clientOf(record)

      yield* client.debugger.agentControl({
        headers: { [Api.ConsumerHeader]: { kind: "tui", name: "efftui" } },
        payload: { enabled: true },
      })

      const warning = yield* ServeProcess.eventually(
        fs
          .readFileString(ServeProcess.stateFile(home, "log", "serve.log"))
          .pipe(Effect.map(String.split("\n")), Effect.map(Array.findFirst((line) => line.includes("A TUI claim")))),
      )

      expect(warning).toMatch(
        /level=WARN .*message="A TUI claim from a consumer with no open event stream: agent control on" debugger\.consumer=tui:efftui$/,
      )
    }),
  processBudget,
)
