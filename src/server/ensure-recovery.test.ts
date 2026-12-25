import { expect } from "bun:test"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Redacted from "effect/Redacted"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"
import * as TestConsole from "effect/testing/TestConsole"

import { BunServices } from "@effect/platform-bun"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { ensureHome } from "@efftui/testing/ensure-session.ts"
import { freePort } from "@efftui/testing/free-port.ts"
import { recordFile, stateFile } from "@efftui/testing/serve-process.ts"

import { IngestStatus, InstanceId } from "./Api.ts"
import * as Ensure from "./ensure.ts"
import * as SessionRecord from "./record.ts"
import * as StopOutcome from "./stop-outcome.ts"

const it = testEffect(BunServices.layer)

const quick = {
  poll: Duration.millis(25),
  ready: Duration.seconds(15),
  hungAfter: 3,
  stopGrace: Duration.millis(500),
  killWait: Duration.seconds(5),
}

const hungIncumbent = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const port = yield* freePort
  const home = yield* ensureHome(port)

  const child = yield* spawner.spawn(
    ChildProcess.make(process.execPath, ["--eval", "setInterval(() => {}, 1000)"], {
      env: home.environment,
      extendEnv: false,
      stdout: "ignore",
      stderr: "ignore",
      forceKillAfter: "5 seconds",
    }),
  )

  const calls = yield* Ref.make(0)

  const api = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({
        port: 0,
        hostname: "127.0.0.1",
        fetch() {
          calls.ref.current++

          return new Response(new ReadableStream())
        },
      }),
    ),
    (server) => Effect.promise(() => server.stop(true)),
  )

  const record = SessionRecord.SessionRecord.make({
    id: InstanceId.make("hung-no-outcome"),
    version: "0.0.0",
    pid: SessionRecord.Pid.make(child.pid),
    cwd: home.home,
    port,
    apiUrl: api.url.origin,
    devtoolsUrl: `ws://localhost:${port}`,
    password: Redacted.make("probe"),
    log: stateFile(home.home, "log", "serve.log"),
  })

  const encoded = yield* Function.pipe(record, Schema.encodeEffect(Schema.fromJsonString(SessionRecord.SessionRecord)))

  yield* fs.makeDirectory(stateFile(home.home, "sessions"), { recursive: true })
  yield* fs.writeFileString(recordFile(home.home, port), encoded)

  const within = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    home
      .within(effect)
      .pipe(
        Effect.provideService(SessionRecord.ProbeTimeout, Duration.millis(100)),
        Effect.provideService(Ensure.SessionTimings, quick),
      )

  return { ...home, within, port, record, calls }
})

for (const outcome of ["missing", "failed"] as const) {
  it.live(
    `the first ensure replaces a TERM-responsive hung incumbent with a ${outcome} export outcome`,
    () =>
      Effect.gen(function* () {
        const fixture = yield* hungIncumbent
        const { record, port, within } = fixture
        const failure = StopOutcome.SessionStopFailed.make({ ...record, kind: "WriteFailed", reason: "denied export" })

        if (outcome === "failed") {
          yield* within(
            StopOutcome.writeStopOutcome(record, StopOutcome.StopOutcome.cases.Failed.make({ ...record, failure })),
          )
        }

        const replacement = yield* within(Ensure.ensureSession(port))
        const errorLines = yield* TestConsole.errorLines
        const printed = errorLines.join("\n")

        const probes = yield* Ref.get(fixture.calls)
        const incumbentAlive = yield* SessionRecord.isAlive(record.pid)
        const maybeRecord = yield* within(SessionRecord.readSessionRecord(port))
        const spawned = yield* fixture.spawned
        expect(probes).toBe(3)
        expect(incumbentAlive).toBe(false)
        expect(replacement.record.id).not.toBe(record.id)
        expect(replacement.info.ingestStatus).toEqual(IngestStatus.cases.Listening.make({ port }))
        expect(maybeRecord).toEqual(Option.some(replacement.record))
        expect(spawned).toEqual([replacement.record.pid])
        expect(printed).toContain(`session ${record.pid} (${record.id}) on port ${port}`)
        expect(printed).toContain(outcome === "missing" ? "export is unconfirmed" : "denied export")
      }),
    60_000,
  )
}

it.live(
  "explicit stop keeps its typed unconfirmed outcome after TERM",
  () =>
    Effect.gen(function* () {
      const { record, port, within, spawned } = yield* hungIncumbent
      const failure = yield* within(Ensure.stopSession(port)).pipe(Effect.flip)

      const alive = yield* SessionRecord.isAlive(record.pid)
      const spawnedPids = yield* spawned
      expect(failure).toEqual(StopOutcome.SessionStopUnconfirmed.make({ port, id: record.id, pid: record.pid }))
      expect(alive).toBe(false)
      expect(spawnedPids).toEqual([])
    }),
  60_000,
)

it.live(
  "a corrupt outcome blocks automatic replacement and stays available for diagnosis",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { home, record, port, within, spawned } = yield* hungIncumbent
      const file = stateFile(home, "sessions", `${port}.${record.id}.stop.json`)

      yield* fs.writeFileString(file, "corrupt")

      const failure = yield* within(Ensure.ensureSession(port)).pipe(Effect.flip)

      const alive = yield* SessionRecord.isAlive(record.pid)
      const spawnedPids = yield* spawned
      const retained = yield* fs.readFileString(file)
      expect(failure).toBeInstanceOf(Ensure.StateUnavailable)
      expect(alive).toBe(false)
      expect(spawnedPids).toEqual([])
      expect(retained).toBe("corrupt")
    }),
  60_000,
)
