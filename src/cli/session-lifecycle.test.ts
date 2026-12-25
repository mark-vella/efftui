import { expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as String from "effect/String"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { BunServices } from "@effect/platform-bun"
import { SessionInfo, SessionView } from "@efftui/server/Api.ts"
import { ensureSession } from "@efftui/server/ensure.ts"
import { isAlive, readSessionRecord } from "@efftui/server/record.ts"
import { runAgentCli } from "@efftui/testing/agent-cli.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { ensureHome } from "@efftui/testing/ensure-session.ts"
import { freePort } from "@efftui/testing/free-port.ts"
import * as ServeProcess from "@efftui/testing/serve-process.ts"

import { SessionNotAdopted } from "./errors.ts"

const it = testEffect(BunServices.layer)

const decode = <A, I>(schema: Schema.Codec<A, I>) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(schema)))

it.live(
  "bare session ensures and prints its view while status starts nothing",
  () =>
    Effect.gen(function* () {
      const port = yield* freePort
      const { home, within } = yield* ensureHome(port)
      const cwd = home
      const status = yield* runAgentCli(["session", "status", "--port", `${port}`], { home, cwd })

      expect(status.exitCode).toBe(ChildProcessSpawner.ExitCode(1))
      expect(status.stdout).toBe(`{"_tag":"NoSession","port":${port},"record":"Missing"}\n`)
      const maybeUnregistered = yield* within(readSessionRecord(port))
      expect(maybeUnregistered).toEqual(Option.none())

      const bare = yield* runAgentCli(["session", "--port", `${port}`], { home, cwd })
      const view = yield* Function.pipe(bare.stdout, decode(SessionView))
      const record = yield* within(readSessionRecord(port)).pipe(Effect.flatMap(Effect.fromOption))

      expect(bare.exitCode).toBe(ChildProcessSpawner.ExitCode(0))
      expect(view.info.id).toBe(record.id)
      expect(view.info.pid).toBe(record.pid)
      expect(bare.stderr).toContain(`started session ${record.pid}`)
    }),
  60_000,
)

for (const command of ["stop", "restart"] as const) {
  it.live(
    `a suspended foreign session refuses ${command} without adoption and remains alive`,
    () =>
      Effect.gen(function* () {
        const port = yield* freePort
        const { home, within } = yield* ensureHome(port)
        const session = yield* within(ensureSession(port))

        yield* Effect.addFinalizer(() =>
          Effect.try({ try: () => process.kill(session.record.pid, "SIGKILL"), catch: () => "gone" }).pipe(
            Effect.ignore,
          ),
        )
        yield* Effect.sync(() => process.kill(session.record.pid, "SIGSTOP"))

        const result = yield* runAgentCli(["session", command, "--port", `${port}`], { home, cwd: home })
        const failure = yield* Function.pipe(result.stdout, decode(SessionNotAdopted))

        expect(result.exitCode).toBe(ChildProcessSpawner.ExitCode(1))
        expect(failure.sessionCwd).toBe(session.record.cwd)
        const alive = yield* isAlive(session.record.pid)
        expect(alive).toBe(true)
        const maybeRegistered = yield* within(readSessionRecord(port))
        expect(maybeRegistered).toEqual(Option.some(session.record))
      }),
    60_000,
  )

  for (const flag of ["--adopt", "--session"] as const) {
    it.live(
      `a suspended foreign session permits ${command} with ${flag}`,
      () =>
        Effect.gen(function* () {
          const port = yield* freePort
          const { home, within } = yield* ensureHome(port)
          const session = yield* within(ensureSession(port))

          yield* Effect.addFinalizer(() =>
            Effect.try({ try: () => process.kill(session.record.pid, "SIGKILL"), catch: () => "gone" }).pipe(
              Effect.ignore,
            ),
          )
          yield* Effect.sync(() => process.kill(session.record.pid, "SIGSTOP"))

          const flags = flag === "--adopt" ? ["--port", `${port}`, flag] : [flag, `${port}`]
          const result = yield* runAgentCli(["session", command, ...flags], { home, cwd: home })

          expect(result.exitCode).toBe(ChildProcessSpawner.ExitCode(0))
          const alive = yield* isAlive(session.record.pid)
          expect(alive).toBe(false)

          if (command === "restart") {
            const replacement = yield* Function.pipe(result.stdout, decode(SessionInfo))

            expect(replacement.id).not.toBe(session.record.id)
            expect(replacement.port).toBe(port)
          } else {
            expect(result.stdout).toContain('"forced":true')
            const maybeRegistered = yield* within(readSessionRecord(port))
            expect(maybeRegistered).toEqual(Option.none())
          }
        }),
      60_000,
    )
  }

  it.live(
    `${command} reports the mandatory export failure and leaves no replacement`,
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const port = yield* freePort
        const { home, within } = yield* ensureHome(port)
        const session = yield* within(ensureSession(port))
        const client = yield* ServeProcess.clientOf(session.record)

        yield* ServeProcess.startStockClient(port)
        yield* ServeProcess.eventually(
          client.spans
            .list({ query: {} })
            .pipe(Effect.map((spans) => Array.findFirst(spans.roots, (root) => root.name === "fixture.request"))),
        )
        yield* fs.writeFileString(ServeProcess.stateFile(home, "exports"), "blocks the export directory")

        const result = yield* runAgentCli(["session", command, "--port", `${port}`], {
          home,
          cwd: session.record.cwd,
        })

        expect(result.exitCode).toBe(ChildProcessSpawner.ExitCode(1))
        expect(result.stdout).toStartWith('{"_tag":"SessionStopFailed"')
        expect(result.stdout).toContain('"kind":"WriteFailed"')
        expect(result.stderr).toContain("could not export its spans on stop")
        expect(Function.pipe(result.stdout, String.split("\n"), Array.filter(String.isNonEmpty))).toHaveLength(1)
        const alive = yield* isAlive(session.record.pid)
        expect(alive).toBe(false)
        const recordExists = yield* fs.exists(ServeProcess.recordFile(home, port))
        expect(recordExists).toBe(false)
        const maybeRegistered = yield* within(readSessionRecord(port))
        expect(maybeRegistered).toEqual(Option.none())
      }),
    60_000,
  )
}

it.live(
  "CLI stop confirms one mandatory export and consumes its outcome",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const port = yield* freePort
      const { home, within } = yield* ensureHome(port)
      const session = yield* within(ensureSession(port))
      const client = yield* ServeProcess.clientOf(session.record)

      yield* ServeProcess.startStockClient(port)
      yield* ServeProcess.eventually(
        client.spans
          .list({ query: {} })
          .pipe(Effect.map((spans) => Array.findFirst(spans.roots, (root) => root.name === "fixture.request"))),
      )

      const result = yield* runAgentCli(["session", "stop", "--port", `${port}`], {
        home,
        cwd: session.record.cwd,
      })

      const exports = yield* ServeProcess.filesIn(ServeProcess.stateFile(home, "exports"))

      expect(result.exitCode).toBe(ChildProcessSpawner.ExitCode(0))
      expect(result.stdout).toContain('"forced":false')
      expect(exports).toHaveLength(1)

      const exported = yield* Function.pipe(
        exports,
        Array.head,
        Effect.fromOption,
        Effect.flatMap((file) => fs.readFileString(file)),
      )

      expect(exported).toContain("fixture.request")
      const sessionFiles = yield* fs.readDirectory(ServeProcess.stateFile(home, "sessions"))
      expect(Array.filter(sessionFiles, String.endsWith(".stop.json"))).toEqual([])
    }),
  60_000,
)

it.live(
  "an unusable serve log prints one typed CLI failure",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const port = yield* freePort
      const { home } = yield* ensureHome(port)

      yield* fs.makeDirectory(ServeProcess.stateFile(home, "log", "serve.log"), { recursive: true })

      const result = yield* runAgentCli(["info", "--port", `${port}`], { home, cwd: home })

      expect(result.exitCode).toBe(ChildProcessSpawner.ExitCode(1))
      expect(result.stdout).toStartWith('{"_tag":"StateUnavailable"')
      expect(Function.pipe(result.stdout, String.split("\n"), Array.filter(String.isNonEmpty))).toHaveLength(1)
      expect(result.stderr).toContain("open")
      expect(result.stderr).toContain("serve.log")
    }),
  60_000,
)
