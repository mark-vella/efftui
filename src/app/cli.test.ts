import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as String from "effect/String"
import * as CliError from "effect/cli/CliError"
import * as CliOutput from "effect/cli/CliOutput"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"
import * as TestConsole from "effect/testing/TestConsole"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import { DebuggerState } from "@efftui/debugger/domain.ts"
import { jsonLiteral } from "@efftui/debugger/json-literal.ts"
import { IngestStatus } from "@efftui/server/Api.ts"
import { runAgentCli } from "@efftui/testing/agent-cli.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { ensureHome } from "@efftui/testing/ensure-session.ts"
import { freePort } from "@efftui/testing/free-port.ts"
import {
  awaitRecord,
  clientOf,
  efftuiFromSource,
  environmentIn,
  eventually,
  recordFile,
  startServe,
  startStockClient,
  throwawayHome,
} from "@efftui/testing/serve-process.ts"

import { cli } from "./cli.ts"

const it = testEffect(
  Layer.mergeAll(BunServices.layer, BunCrypto.layer, CliOutput.layer(CliOutput.defaultFormatter({ colors: false }))),
)

const PackageVersion = Schema.fromJsonString(Schema.Struct({ version: Schema.String }))

const versionOnDisk = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const manifest = yield* fs.readFileString(path.join(import.meta.dirname, "..", "..", "package.json"))

  return (yield* Schema.decodeEffect(PackageVersion)(manifest)).version
})

const processBudget = Duration.seconds(15).pipe(Duration.toMillis)

const decodeText = <E>(output: Stream.Stream<Uint8Array, E>) => output.pipe(Stream.decodeText(), Stream.mkString)

const runBun = Effect.fnUntraced(function* (program: string, args: ReadonlyArray<string>) {
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  const handle = yield* spawner.spawn(
    ChildProcess.make(process.execPath, [path.resolve(import.meta.dirname, program), ...args], {
      stdin: "ignore",
      forceKillAfter: "5 seconds",
    }),
  )

  const printed = yield* Effect.all(
    { stdout: decodeText(handle.stdout), stderr: decodeText(handle.stderr) },
    { concurrency: "unbounded" },
  )

  return { ...printed, exitCode: yield* handle.exitCode }
})

const typed = (keys: string) => Stream.make(new TextEncoder().encode(keys))

const withBadConfig = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const home = yield* throwawayHome

  yield* fs.makeDirectory(`${home}/config/efftui`, { recursive: true })
  yield* fs.writeFileString(`${home}/config/efftui/config.json`, jsonLiteral({ server: { port: "nope" } }))

  return { home, cwd: home }
})

const ignoredWarnings = (stderr: string) =>
  Array.filter(stderr.split("\n"), (line) => line.includes("Config file ignored, using the defaults")).length

describe("efftui CLI", () => {
  it.live("--version prints the name and the package.json version", () =>
    Effect.gen(function* () {
      const version = yield* versionOnDisk

      yield* cli(["--version"])

      const printed = yield* TestConsole.logLines

      expect(printed).toEqual([`efftui v${version}`])
    }),
  )

  it.live("doctor prints the version and platform, then loads the native renderer", () =>
    Effect.gen(function* () {
      const version = yield* versionOnDisk

      yield* cli(["doctor"])

      const printed = yield* TestConsole.logLines

      expect(printed).toEqual([
        `efftui v${version}`,
        `platform: ${process.platform}-${process.arch}`,
        "renderer: loaded",
        "start lock: acquired and released",
      ])
    }),
  )

  it.live("doctor releases its lock and removes its throwaway state directory", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const directories = yield* Ref.make<ReadonlyArray<string>>([])

      const observed = FileSystem.FileSystem.of({
        ...fs,
        makeTempDirectoryScoped: Effect.fn("FileSystem.makeTempDirectoryScoped")((options) =>
          fs
            .makeTempDirectoryScoped(options)
            .pipe(Effect.tap((directory) => Ref.update(directories, Array.append(directory)))),
        ),
      })

      yield* cli(["doctor"]).pipe(Effect.provideService(FileSystem.FileSystem, observed))

      const created = yield* Ref.get(directories)
      const leftBehind = yield* fs.exists(created[0]!)
      const printed = yield* TestConsole.logLines

      expect(created).toHaveLength(1)
      expect(leftBehind).toBe(false)
      expect(printed).toContain("start lock: acquired and released")
    }),
  )

  it.live(
    "doctor exits 1 when the native start lock cannot load",
    () =>
      Effect.gen(function* () {
        const { stdout, stderr, exitCode } = yield* runBun(
          import.meta.resolve("@efftui/server/fixtures/start-lock-fault.ts").replace("file://", ""),
          ["doctor"],
        )

        expect(exitCode).toBe(ChildProcessSpawner.ExitCode(1))
        expect(stdout).toContain("renderer: loaded")
        expect(stderr).toContain("StartLock.Unavailable: The start lock")
        expect(stderr).toContain("could not load: injected native failure")
        expect(stdout).not.toContain("start lock: acquired and released")
      }),
    processBudget,
  )

  for (const [fixture, tag, message, detail] of [
    [
      "doctor-without-renderer.ts",
      "Doctor.RendererUnavailable",
      "The OpenTUI native library failed to load",
      "/nonexistent/libopentui.so",
    ],
    [
      "doctor-without-tui.ts",
      "Cli.TuiUnavailable",
      "The efftui TUI program failed to load",
      "the TUI program cannot load",
    ],
  ] as const) {
    it.live(
      `doctor exits 1 with ${tag} on stderr when loading fails`,
      () =>
        Effect.gen(function* () {
          const version = yield* versionOnDisk
          const { stdout, stderr, exitCode } = yield* runBun(`fixtures/${fixture}`, ["doctor"])

          expect({ stdout, exitCode }).toEqual({
            stdout: `efftui v${version}\nplatform: ${process.platform}-${process.arch}\n`,
            exitCode: ChildProcessSpawner.ExitCode(1),
          })
          expect(stderr).toContain(`${tag}: ${message}`)
          expect(stderr).toContain(detail)
        }),
      processBudget,
    )
  }

  it.live(
    "a command defect exits 1 with its diagnostic only on stderr",
    () =>
      Effect.gen(function* () {
        const printed = yield* runBun("fixtures/cli-defect.ts", ["info"])

        expect({ stdout: printed.stdout, exitCode: printed.exitCode }).toEqual({
          stdout: "",
          exitCode: ChildProcessSpawner.ExitCode(1),
        })
        expect(printed.stderr).toContain("Error: CLI_DEFECT_SENTINEL")
      }),
    processBudget,
  )

  it.live(
    "doctor exits 1 with ServeUnavailable when the serve program cannot load",
    () =>
      Effect.gen(function* () {
        const version = yield* versionOnDisk

        const { stdout, stderr, exitCode } = yield* runBun("../testing/fixtures/doctor-without-serve.ts", ["doctor"])

        expect({ stdout, exitCode }).toEqual({
          stdout: `efftui v${version}\nplatform: ${process.platform}-${process.arch}\n`,
          exitCode: ChildProcessSpawner.ExitCode(1),
        })
        expect(stderr).toContain("Cli.ServeUnavailable: The efftui serve program failed to load")
        expect(stderr).toContain("the serve program cannot load")
      }),
    processBudget,
  )

  it.live(
    "an unknown flag exits the process with 1",
    () =>
      Effect.gen(function* () {
        const { stderr, exitCode } = yield* runBun("../index.tsx", ["--bogus"])

        expect({ stderr, exitCode }).toEqual({
          stderr: "\nERROR\n  Unrecognized flag: --bogus in command efftui\n",
          exitCode: ChildProcessSpawner.ExitCode(1),
        })
      }),
    processBudget,
  )

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    it.live(
      `the embedded TUI retains exit 130 on ${signal} and removes its session record`,
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
          const home = yield* throwawayHome
          const port = yield* freePort
          const environment = yield* environmentIn(home)

          yield* fs.makeDirectory(`${home}/config/efftui`, { recursive: true })
          yield* fs.writeFileString(`${home}/config/efftui/config.json`, jsonLiteral({ server: { port } }))

          const [command = process.execPath, ...args] = efftuiFromSource

          const handle = yield* spawner.spawn(
            ChildProcess.make(command, [...args, "--embedded"], {
              env: { ...environment, TERM: "xterm-256color" },
              extendEnv: false,
              forceKillAfter: "5 seconds",
              stdin: "pipe",
            }),
          )

          yield* handle.stdout.pipe(Stream.runDrain, Effect.forkScoped)
          yield* handle.stderr.pipe(Stream.runDrain, Effect.forkScoped)
          yield* awaitRecord(home, port)
          yield* handle.kill({ killSignal: signal })

          const exitCode = yield* handle.exitCode
          const recorded = yield* fs.exists(recordFile(home, port))

          expect(exitCode).toBe(ChildProcessSpawner.ExitCode(130))
          expect(recorded).toBe(false)
        }),
      processBudget,
    )

    it.live(
      `an interrupted doctor command retains exit 130 on ${signal}`,
      () =>
        Effect.gen(function* () {
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
          const home = yield* throwawayHome
          const environment = yield* environmentIn(home)
          const program = new URL("../testing/fixtures/interrupted-doctor.ts", import.meta.url).pathname

          const handle = yield* spawner.spawn(
            ChildProcess.make(process.execPath, [program, "doctor"], {
              env: environment,
              extendEnv: false,
              forceKillAfter: "5 seconds",
              stdin: "ignore",
            }),
          )

          yield* handle.stdout.pipe(
            Stream.decodeText(),
            Stream.filter((text) => text.includes("doctor held")),
            Stream.take(1),
            Stream.runHead,
          )
          yield* handle.kill({ killSignal: signal })

          const exitCode = yield* handle.exitCode

          expect(exitCode).toBe(ChildProcessSpawner.ExitCode(130))
        }),
      processBudget,
    )
  }

  const withSessionOnItsPort = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const home = yield* throwawayHome
    const port = yield* freePort
    const environment = yield* environmentIn(home)

    yield* fs.makeDirectory(`${home}/config/efftui`, { recursive: true })
    yield* fs.writeFileString(`${home}/config/efftui/config.json`, jsonLiteral({ server: { port } }))
    yield* startServe(environment, ["--port", `${port}`])

    const record = yield* awaitRecord(home, port)

    return { environment: { ...environment, TERM: "xterm-256color" }, record }
  })

  const startTui = Effect.fnUntraced(function* (
    environment: Record<string, string>,
    args: ReadonlyArray<string>,
    cwd?: string,
  ) {
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const [command = process.execPath, ...prefix] = efftuiFromSource

    const handle = yield* spawner.spawn(
      ChildProcess.make(command, [...prefix, ...args], {
        env: environment,
        extendEnv: false,
        forceKillAfter: "5 seconds",
        stdin: { stream: "pipe", endOnDone: false },
        cwd: cwd ?? path.resolve("."),
      }),
    )

    const stdout = yield* Ref.make("")

    yield* handle.stdout.pipe(
      Stream.decodeText(),
      Stream.runForEach((text) => Ref.update(stdout, (printed) => printed + text)),
      Effect.forkScoped,
    )
    yield* handle.stderr.pipe(Stream.runDrain, Effect.forkScoped)

    const printed = (text: string) =>
      Ref.get(stdout).pipe(Effect.map(Option.liftPredicate(String.includes(text))), eventually())

    return { handle, stdout: Ref.get(stdout), printed }
  })

  it.live(
    "a TUI reopens stopped ingestion without restarting it, and starts it only on request",
    () =>
      Effect.gen(function* () {
        const { environment, record } = yield* withSessionOnItsPort
        const client = yield* clientOf(record)

        yield* client.writes.stopServer({ headers: {} })

        const first = yield* startTui(environment, [])

        yield* first.printed("Server stopped")
        expect((yield* client.session.session({ query: {} })).info.ingestStatus).toEqual(
          IngestStatus.cases.Stopped.make({}),
        )
        yield* typed("q").pipe(Stream.run(first.handle.stdin))

        const firstExit = yield* first.handle.exitCode

        expect(firstExit).toBe(ChildProcessSpawner.ExitCode(0))

        const reopened = yield* startTui(environment, [])

        yield* reopened.printed("Server stopped")
        expect((yield* client.session.session({ query: {} })).info.id).toBe(record.id)
        yield* typed("\u0018ss").pipe(Stream.run(reopened.handle.stdin))
        yield* reopened.printed("Server listening on port")
        expect((yield* client.session.session({ query: {} })).info.ingestStatus).toEqual(
          IngestStatus.cases.Listening.make({ port: record.port }),
        )
        yield* typed("q").pipe(Stream.run(reopened.handle.stdin))

        const reopenedExit = yield* reopened.handle.exitCode

        expect(reopenedExit).toBe(ChildProcessSpawner.ExitCode(0))
      }),
    processBudget,
  )

  it.live(
    "the TUI attaches to the session on its port; q quits it, leaving the session collecting, and prints where",
    () =>
      Effect.gen(function* () {
        const { environment, record } = yield* withSessionOnItsPort
        const tui = yield* startTui(environment, [])

        yield* tui.printed("quit")
        yield* typed("q").pipe(Stream.run(tui.handle.stdin))

        const exitCode = yield* tui.handle.exitCode
        const stdout = yield* tui.stdout

        expect(exitCode).toBe(ChildProcessSpawner.ExitCode(0))
        expect(stdout).toEndWith(`session ${record.pid} still collecting at ${record.apiUrl}\n`)

        const client = yield* clientOf(record)

        yield* startStockClient(record.port)

        const span = yield* eventually(
          client.spans
            .list({ query: {} })
            .pipe(Effect.map(({ roots }) => Array.findFirst(roots, (root) => root.name === "fixture.request"))),
        )

        const counter = yield* eventually(
          client.metrics
            .current({ query: {} })
            .pipe(
              Effect.map(({ frame }) =>
                Array.findFirst("views" in frame ? frame.views : [], (view) => view.id === "fixture.requests"),
              ),
            ),
        )

        expect(span.name).toBe("fixture.request")
        expect(counter.headline).toBe("3")
        expect((yield* client.session.info()).pid).toBe(record.pid)
        expect((yield* client.debugger.status({ headers: {} })).state).toEqual(DebuggerState.cases.Detached.make({}))
      }),
    processBudget,
  )

  for (const mode of ["read-only", "adopt", "session"] as const) {
    it.live(
      `the TUI outside the session directory ${mode === "read-only" ? "refuses writes with a notice" : `writes with --${mode}`}`,
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const { environment, record } = yield* withSessionOnItsPort
          const cwd = `${environment.HOME}/elsewhere`

          yield* fs.makeDirectory(cwd)

          const args = Match.value(mode).pipe(
            Match.when("adopt", () => ["--adopt"]),
            Match.when("session", () => ["--session", `${record.port}`]),
            Match.when("read-only", () => []),
            Match.exhaustive,
          )

          const tui = yield* startTui(environment, args, cwd)
          const client = yield* clientOf(record)

          yield* tui.printed(mode === "read-only" ? "read-only" : "quit")
          yield* typed("\u0018sx").pipe(Stream.run(tui.handle.stdin))

          if (mode === "read-only") {
            yield* tui.printed(`The session on port ${record.port}`)

            expect((yield* client.session.info()).ingestStatus).toEqual(
              IngestStatus.cases.Listening.make({ port: record.port }),
            )
          } else {
            yield* eventually(
              client.session
                .session({ query: {} })
                .pipe(
                  Effect.map(({ info }) =>
                    IngestStatus.guards.Stopped(info.ingestStatus) ? Option.some(info) : Option.none(),
                  ),
                ),
            )
          }

          yield* typed("q").pipe(Stream.run(tui.handle.stdin))

          const exitCode = yield* tui.handle.exitCode
          const stdout = yield* tui.stdout

          expect(exitCode).toBe(ChildProcessSpawner.ExitCode(0))
          expect(stdout).toEndWith(`session ${record.pid} still collecting at ${record.apiUrl}\n`)
        }),
      processBudget,
    )
  }

  it.live(
    "the TUI starts a session when none runs on its port, and SIGTERM ends the TUI with 130 leaving that session collecting",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const port = yield* freePort
        const { home, environment } = yield* ensureHome(port)

        yield* fs.makeDirectory(`${home}/config/efftui`, { recursive: true })
        yield* fs.writeFileString(`${home}/config/efftui/config.json`, jsonLiteral({ server: { port } }))

        const tui = yield* startTui({ ...environment, TERM: "xterm-256color" }, [])
        const record = yield* awaitRecord(home, port)

        yield* tui.printed("quit")
        yield* tui.handle.kill({ killSignal: "SIGTERM" })

        const exitCode = yield* tui.handle.exitCode
        const stdout = yield* tui.stdout
        const afterwards = yield* awaitRecord(home, port)

        expect(exitCode).toBe(ChildProcessSpawner.ExitCode(130))
        expect(record.pid).not.toBe(tui.handle.pid)
        expect(stdout).toEndWith(`session ${record.pid} still collecting at ${record.apiUrl}\n`)
        expect(afterwards).toEqual(record)
        expect((yield* clientOf(record).pipe(Effect.flatMap((client) => client.session.info()))).pid).toBe(record.pid)
      }),
    processBudget,
  )

  it.live(
    "the TUI with --embedded starts while a session runs on its port",
    () =>
      Effect.gen(function* () {
        const { environment } = yield* withSessionOnItsPort
        const tui = yield* startTui(environment, ["--embedded"])

        yield* tui.printed("\u001b[?1049h")

        const running = yield* tui.handle.isRunning

        expect(running).toBe(true)
      }),
    processBudget,
  )

  it.live("an unknown flag fails with help and the unrecognized option", () =>
    Effect.gen(function* () {
      const error = yield* cli(["--bogus"]).pipe(Effect.flip)

      expect(error).toEqual(
        CliError.ShowHelp.make({
          commandPath: ["efftui"],
          errors: [CliError.UnrecognizedOption.make({ option: "--bogus", command: ["efftui"], suggestions: [] })],
        }),
      )
    }),
  )
})

describe("a config file that does not decode", () => {
  for (const args of [["--version"], ["--help"], ["doctor"]]) {
    it.live(
      `efftui ${args.join(" ")} does not read it`,
      () =>
        Effect.gen(function* () {
          const where = yield* withBadConfig
          const { exitCode, stderr } = yield* runAgentCli(args, where)

          expect({ exitCode, stderr }).toEqual({ exitCode: ChildProcessSpawner.ExitCode(0), stderr: "" })
        }),
      processBudget,
    )
  }

  for (const [args, printed] of [
    [["session", "status"], `{"_tag":"NoSession","port":34437,"record":"Missing"}\n`],
    [["events", "--topics", "bogus"], `{"_tag":"InvalidEventTopics","topics":"bogus"}\n`],
  ] as const) {
    it.live(
      `efftui ${args.join(" ")} warns once that it ignores the file and runs on the defaults`,
      () =>
        Effect.gen(function* () {
          const where = yield* withBadConfig
          const { exitCode, stdout, stderr } = yield* runAgentCli(args, where)

          expect({ exitCode, stdout, warnings: ignoredWarnings(stderr) }).toEqual({
            exitCode: ChildProcessSpawner.ExitCode(1),
            stdout: printed,
            warnings: 1,
          })
        }),
      processBudget,
    )
  }
})
