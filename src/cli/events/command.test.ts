import { describe, expect } from "bun:test"
import type * as Cause from "effect/Cause"
import * as Config from "effect/Config"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import type * as PlatformError from "effect/PlatformError"
import * as Queue from "effect/Queue"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import { DebugAuthority, DebuggerChange } from "@efftui/debugger/DebugAuthority.ts"
import { jsonLiteral } from "@efftui/debugger/json-literal.ts"
import { SessionEvent } from "@efftui/server/Api.ts"
import { SessionEndpoint } from "@efftui/server/SessionEndpoint.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { isWithin } from "@efftui/session/path.ts"
import { runAgentCli } from "@efftui/testing/agent-cli.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { freePort } from "@efftui/testing/free-port.ts"
import { inSession } from "@efftui/testing/session-api.ts"

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer))

const processBudget = Duration.toMillis(Duration.seconds(15))

const decodeLine = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(SessionEvent)))

const throwawayHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "efftui-events-cli-" })

  return {
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_STATE_HOME: path.join(home, "state"),
  }
})

const efftui = Effect.fnUntraced(function* (
  args: ReadonlyArray<string>,
  environment: Record<string, string>,
  cwd: string,
) {
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  const searchPath = yield* Config.String("PATH").pipe(
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv()),
  )

  return yield* spawner.spawn(
    ChildProcess.make(process.execPath, [path.resolve(import.meta.dirname, "..", "..", "index.tsx"), ...args], {
      cwd,
      stdin: "ignore",
      env: { ...environment, PATH: searchPath },
      forceKillAfter: "5 seconds",
    }),
  )
})

const firstLine = <E>(output: Stream.Stream<Uint8Array, E>) =>
  output.pipe(Stream.decodeText(), Stream.splitLines, Stream.runHead, Effect.flatMap(Effect.fromOption))

describe("efftui events", () => {
  it.live(
    "prints the snapshot and each followed event as one JSON line, limited to --topics",
    () =>
      Effect.gen(function* () {
        const environment = yield* throwawayHome

        yield* inSession(
          Effect.gen(function* () {
            const authority = yield* DebugAuthority
            const endpoint = yield* SessionEndpoint
            const lines = yield* Queue.unbounded<string, Cause.Done | PlatformError.PlatformError>()
            const handle = yield* efftui(["events", "--topics", "debugger"], environment, ".")

            yield* handle.stdout.pipe(
              Stream.decodeText(),
              Stream.splitLines,
              Stream.runIntoQueue(lines),
              Effect.forkScoped,
            )

            const snapshot = yield* Queue.take(lines).pipe(Effect.flatMap(decodeLine))

            expect(snapshot).toMatchObject({ type: "session.snapshot", instanceId: endpoint.id, seq: 0 })

            yield* authority.setAgentControl({ enabled: true, by: tuiConsumer })

            const updated = yield* Queue.take(lines).pipe(Effect.flatMap(decodeLine))

            expect(updated).toMatchObject({
              type: "debugger.updated",
              seq: 1,
              change: DebuggerChange.cases.AgentControlSet.make({ by: tuiConsumer, enabled: true }),
            })
          }),
          { environment },
        )
      }),
    processBudget,
  )

  it.live(
    "follows a session started in another directory, with the cwdMatch notice on stderr",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const environment = yield* throwawayHome
        const port = yield* freePort
        const sessionCwd = yield* fs.realPath(".")
        const path = yield* Path.Path

        const sibling = yield* fs.makeTempDirectoryScoped({
          directory: path.dirname(sessionCwd),
          prefix: "efftui-caller-",
        })

        const cwd = yield* fs.realPath(sibling)

        expect(isWithin(path, sessionCwd, cwd)).toBe(false)

        yield* inSession(
          Effect.gen(function* () {
            const handle = yield* efftui(["events", "--port", `${port}`], environment, cwd)

            const [notice, snapshot] = yield* Effect.all(
              [firstLine(handle.stderr), firstLine(handle.stdout).pipe(Effect.flatMap(decodeLine))],
              { concurrency: "unbounded" },
            )

            expect(notice).toBe(
              `efftui: the session on port ${port} was started in ${sessionCwd}, which does not contain ${cwd} (cwdMatch: false)`,
            )
            expect(snapshot).toMatchObject({ type: "session.snapshot", seq: 0 })
          }),
          { settings: { server: { port } }, environment },
        )
      }),
    processBudget,
  )

  for (const topics of ["", "bogus", ",,", "metrics,bogus"]) {
    for (const live of [false, true]) {
      it.live(
        `rejects invalid topics ${jsonLiteral(topics)} with typed JSON stdout and a stderr notice ${live ? "with a live session" : "without a session"}`,
        () =>
          Effect.gen(function* () {
            const environment = yield* throwawayHome
            const port = yield* freePort

            const check = Effect.gen(function* () {
              const printed = yield* runAgentCli(["events", "--topics", topics, "--port", `${port}`], {
                home: environment.HOME,
                cwd: environment.HOME,
              })

              expect(printed).toEqual({
                exitCode: ChildProcessSpawner.ExitCode(1),
                stdout: `{"_tag":"InvalidEventTopics","topics":${jsonLiteral(topics)}}\n`,
                stderr:
                  "efftui: Event topics must be a nonempty comma-separated list of clients, metrics, polling, debugger, spans or ingest\n",
              })
            })

            yield* live ? inSession(check, { settings: { server: { port } }, environment }) : check
          }),
        processBudget,
      )
    }
  }

  it.live(
    "starts a session when none is live, and exits 1 with IngestUnavailable, printed like every agent command's failure, when its port is held",
    () =>
      Effect.gen(function* () {
        const { HOME } = yield* throwawayHome
        const port = yield* freePort
        const stop = runAgentCli(["session", "stop", "--port", `${port}`], { home: HOME, cwd: HOME })

        yield* Effect.acquireRelease(
          Effect.sync(() => Bun.serve({ port, hostname: "127.0.0.1", fetch: () => new Response("not efftui") })),
          (server) => Effect.promise(() => server.stop(true)),
        )
        yield* Effect.addFinalizer(() => Effect.ignore(stop))

        const printed = yield* runAgentCli(["events", "--port", `${port}`], { home: HOME, cwd: HOME })
        const stopped = yield* stop

        expect(printed).toEqual({
          exitCode: ChildProcessSpawner.ExitCode(1),
          stdout: `{"_tag":"IngestUnavailable","port":${port},"reason":"AddressInUse"}\n`,
          stderr: `efftui: The DevTools listener could not open port ${port} because another process is using it. Free the port or start a session on another port\n`,
        })
        expect(stopped.stdout).toStartWith(`{"_tag":"Stopped","port":${port},`)
      }),
    processBudget,
  )
})
