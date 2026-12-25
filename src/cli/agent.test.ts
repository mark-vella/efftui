import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Cause from "effect/Cause"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Redacted from "effect/Redacted"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import { AgentIdleTimeout, DebugAuthority } from "@efftui/debugger/DebugAuthority.ts"
import * as DebuggerDomain from "@efftui/debugger/domain.ts"
import { debuggeeTestTimeout, spawnInspectable } from "@efftui/debugger/fixtures/inspectable-process.ts"
import { DevToolsClients, devToolsClientsLayer } from "@efftui/devtools/clients.ts"
import { ClientId, ServerStatus } from "@efftui/devtools/domain.ts"
import { InitialPollInterval, metricsPollerLayer } from "@efftui/metrics/poller.ts"
import { PollingStatus } from "@efftui/metrics/polling.ts"
import * as Api from "@efftui/server/Api.ts"
import { AttachView } from "@efftui/server/DebuggerApi.ts"
import { SessionEndpoint } from "@efftui/server/SessionEndpoint.ts"
import { Pid, SessionRecord } from "@efftui/server/record.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { isWithin } from "@efftui/session/path.ts"
import { SessionRevision } from "@efftui/session/writes.ts"
import { runAgentCli } from "@efftui/testing/agent-cli.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { freePort } from "@efftui/testing/free-port.ts"
import { holdDetachReply } from "@efftui/testing/lease-proxy.ts"
import { connectMetricsApp, counter } from "@efftui/testing/metrics-app.ts"
import * as ServeProcess from "@efftui/testing/serve-process.ts"
import * as SessionApi from "@efftui/testing/session-api.ts"
import { spanStoreLayer } from "@efftui/tracer/SpanStore.ts"

import { attach } from "./agent.ts"
import { cliServices } from "./commands.ts"
import * as CliErrors from "./errors.ts"
import { storedLease, storeLease } from "./lease-file.ts"

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer))

const processBudget = Duration.toMillis(Duration.seconds(30))

const failed = ChildProcessSpawner.ExitCode(1)

const succeeded = ChildProcessSpawner.ExitCode(0)

const polledOnRequest = Layer.mergeAll(
  spanStoreLayer,
  metricsPollerLayer.pipe(Layer.provide(Layer.succeed(InitialPollInterval, Duration.hours(1)))),
).pipe(Layer.provideMerge(devToolsClientsLayer))

const sessionHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "efftui-cli-" })
  const port = yield* freePort

  return { home, port, stateHome: path.join(home, "state") }
})

const inSessionAt = <A, E, R>(
  where: { readonly port: number; readonly stateHome: string },
  body: Effect.Effect<A, E, R>,
) =>
  SessionApi.inSession(body, {
    settings: { server: { port: where.port } },
    environment: { XDG_STATE_HOME: where.stateHome },
    services: polledOnRequest,
  })

const elsewhere = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const sessionCwd = yield* fs.realPath(".")
  const sibling = yield* fs.makeTempDirectoryScoped({ directory: path.dirname(sessionCwd), prefix: "efftui-caller-" })
  const cwd = yield* fs.realPath(sibling)

  expect(isWithin({ path, sessionCwd, directory: cwd })).toBe(false)

  return cwd
})

const here = FileSystem.FileSystem.use((fs) => fs.realPath("."))

const decodeLine = <A, I>(schema: Schema.Codec<A, I>) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(schema)))

const startListening = DevToolsClients.use((clients) =>
  clients.start(0).pipe(
    Effect.andThen(
      clients.status.pipe(
        Stream.filter(ServerStatus.$is("Listening")),
        Stream.runHead,
        Effect.flatMap(Effect.fromOption),
      ),
    ),
    Effect.map((record) => record.port),
  ),
)

describe("efftui agent commands against a live session", () => {
  it.live(
    "efftui metrics prints the frame GET /api/metrics serves for the same session",
    () =>
      Effect.gen(function* () {
        const where = yield* sessionHome
        const cwd = yield* here

        yield* inSessionAt(
          where,
          Effect.gen(function* () {
            const client = yield* SessionApi.apiClient
            const credentials = yield* SessionApi.sessionCredentials
            const devtoolsPort = yield* startListening

            yield* connectMetricsApp(devtoolsPort, [counter("requests", 7)])
            yield* client.writes.selectClient({ headers: {}, payload: { clientId: ClientId.make(1) } })
            yield* client.metrics.refresh({ query: {}, payload: {} })

            const printed = yield* runAgentCli(["metrics", "--port", `${where.port}`], { home: where.home, cwd })
            const curled = yield* SessionApi.request("GET", "/api/metrics", credentials)

            const fromCli = yield* Function.pipe(printed.stdout, decodeLine(Api.MetricsView))
            const fromCurl = yield* Function.pipe(curled.body, decodeLine(Api.MetricsView))

            expect({ exitCode: printed.exitCode, stderr: printed.stderr }).toEqual({ exitCode: succeeded, stderr: "" })
            expect(fromCli).toEqual(fromCurl)
            expect(fromCli.status).toEqual(PollingStatus.cases.Polling.make({ clientId: ClientId.make(1) }))
            expect(fromCli.meta.returned).toBe(1)
          }),
        )
      }),
    processBudget,
  )

  it.live(
    "a write from outside the session's directory exits 1 with SessionNotAdopted and changes nothing; --adopt and --session make it",
    () =>
      Effect.gen(function* () {
        const where = yield* sessionHome
        const cwd = yield* elsewhere
        const sessionCwd = yield* here

        yield* inSessionAt(
          where,
          Effect.gen(function* () {
            const client = yield* SessionApi.apiClient
            const pause = ["polling", "--pause", "--port", `${where.port}`, "--agent", "claude"]
            const notice = `efftui: the session on port ${where.port} was started in ${sessionCwd}, which does not contain ${cwd} (cwdMatch: false)\n`

            const refused = yield* runAgentCli(pause, { home: where.home, cwd })
            const unchanged = yield* client.session.session({ query: {} })

            const adopted = yield* runAgentCli([...pause, "--adopt"], { home: where.home, cwd })
            const written = yield* Function.pipe(adopted.stdout, decodeLine(Api.PollingWritten))

            const resumed = yield* runAgentCli(["polling", "--resume", "--session", `${where.port}`], {
              home: where.home,
              cwd,
            })

            const after = yield* client.session.session({ query: {} })

            expect(refused).toEqual({
              exitCode: failed,
              stdout: `{"_tag":"SessionNotAdopted","port":${where.port},"cwd":"${cwd}","sessionCwd":"${sessionCwd}"}\n`,
              stderr: `efftui: The session on port ${where.port} was started in ${sessionCwd}; pass --adopt or --session ${where.port} to change it from ${cwd}\n`,
            })
            expect(unchanged.writes.revision).toBe(SessionRevision.make(0))
            expect({ exitCode: adopted.exitCode, stderr: adopted.stderr }).toEqual({
              exitCode: succeeded,
              stderr: notice,
            })
            expect({ revision: written.revision, consumer: written.consumer }).toEqual({
              revision: SessionRevision.make(1),
              consumer: { kind: "agent", name: "claude" },
            })
            expect({ exitCode: resumed.exitCode, stderr: resumed.stderr }).toEqual({
              exitCode: succeeded,
              stderr: notice,
            })
            expect(after.writes.revision).toBe(SessionRevision.make(2))
            expect(Option.map(after.writes.last, (writer) => writer.consumer)).toEqual(
              Option.some({ kind: "agent", name: "cli" }),
            )
          }),
        )
      }),
    processBudget,
  )

  it.live(
    "a read from outside the session's directory prints the API's answer and a notice on stderr",
    () =>
      Effect.gen(function* () {
        const where = yield* sessionHome
        const cwd = yield* elsewhere
        const sessionCwd = yield* here

        yield* inSessionAt(
          where,
          Effect.gen(function* () {
            const printed = yield* runAgentCli(["clients", "--port", `${where.port}`], { home: where.home, cwd })

            expect({ exitCode: printed.exitCode, stderr: printed.stderr }).toEqual({
              exitCode: succeeded,
              stderr: `efftui: the session on port ${where.port} was started in ${sessionCwd}, which does not contain ${cwd} (cwdMatch: false)\n`,
            })
            const page = yield* Function.pipe(printed.stdout, decodeLine(Api.ClientsPage))
            expect(page).toEqual({
              clients: [],
              active: Option.none(),
              meta: { limit: 0, total: 0, returned: 0, truncated: false, byteBudgetReached: false, clippedValues: 0 },
            })
          }),
        )
      }),
    processBudget,
  )

  it.live(
    "session status, with no record on the port or one whose session is gone, exits 1 with NoSession",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const where = yield* sessionHome
        const cwd = yield* here
        const sessions = path.join(where.stateHome, "efftui", "sessions")
        const status = ["session", "status", "--port", `${where.port}`]

        const missing = yield* runAgentCli(status, { home: where.home, cwd })

        const gone = yield* Function.pipe(
          {
            id: Api.InstanceId.make("gone"),
            version: "0.0.0",
            pid: Pid.make(process.pid),
            cwd,
            port: where.port,
            apiUrl: "http://127.0.0.1:9",
            devtoolsUrl: `ws://localhost:${where.port}`,
            password: Redacted.make("password"),
            log: path.join(where.stateHome, "efftui", "log", "tui.log"),
          },
          Schema.encodeEffect(Schema.fromJsonString(SessionRecord)),
        )

        yield* fs.makeDirectory(sessions, { recursive: true })
        yield* fs.writeFileString(path.join(sessions, `${where.port}.json`), gone)

        const stale = yield* runAgentCli(status, { home: where.home, cwd })

        expect(missing).toEqual({
          exitCode: failed,
          stdout: `{"_tag":"NoSession","port":${where.port},"record":"Missing"}\n`,
          stderr: `efftui: No efftui session is registered on port ${where.port}. Run efftui session --port ${where.port} to find or start a session\n`,
        })
        expect(stale).toEqual({
          exitCode: failed,
          stdout: `{"_tag":"NoSession","port":${where.port},"record":"Stale"}\n`,
          stderr: `efftui: The efftui session registered on port ${where.port} no longer answers. Run efftui session --port ${where.port} to find or start a session\n`,
        })
      }),
    processBudget,
  )

  it.live(
    "with no live session a command starts one; session restart replaces it and session stop ends it",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const where = yield* sessionHome
        const cwd = yield* here
        const port = ["--port", `${where.port}`]
        const record = path.join(where.stateHome, "efftui", "sessions", `${where.port}.json`)
        const log = path.join(where.stateHome, "efftui", "log", "serve.log")

        yield* Effect.addFinalizer(() =>
          runAgentCli(["session", "stop", ...port], { home: where.home, cwd }).pipe(Effect.ignore),
        )

        const started = yield* runAgentCli(["info", ...port], { home: where.home, cwd })
        const first = yield* Function.pipe(started.stdout, decodeLine(Api.SessionInfo))

        const restarted = yield* runAgentCli(["session", "restart", ...port], { home: where.home, cwd })
        const second = yield* Function.pipe(restarted.stdout, decodeLine(Api.SessionInfo))

        const stopped = yield* runAgentCli(["session", "stop", ...port], { home: where.home, cwd })
        const again = yield* runAgentCli(["session", "stop", ...port], { home: where.home, cwd })

        expect({ exitCode: started.exitCode, stderr: started.stderr }).toEqual({
          exitCode: succeeded,
          stderr: `efftui: started session ${first.pid} on port ${where.port}; its log is ${log}\n`,
        })
        expect(first).toMatchObject({
          port: where.port,
          cwd,
          ingestStatus: Api.IngestStatus.cases.Listening.make({ port: where.port }),
        })
        expect({ exitCode: restarted.exitCode, stderr: restarted.stderr }).toEqual({
          exitCode: succeeded,
          stderr: `efftui: started session ${second.pid} on port ${where.port}; its log is ${log}\n`,
        })
        expect(second.id).not.toBe(first.id)
        expect(second.ingestStatus).toEqual(Api.IngestStatus.cases.Listening.make({ port: where.port }))
        expect(stopped).toEqual({
          exitCode: succeeded,
          stdout: `{"_tag":"Stopped","port":${where.port},"id":"${second.id}","pid":${second.pid},"forced":false}\n`,
          stderr: "",
        })
        expect(again).toEqual({
          exitCode: succeeded,
          stdout: `{"_tag":"NotRunning","port":${where.port}}\n`,
          stderr: "",
        })
        const recordExists = yield* fs.exists(record)
        expect(recordExists).toBe(false)
      }),
    processBudget,
  )

  it.live(
    "session stop from outside the session's directory exits 1 with SessionNotAdopted and leaves it running",
    () =>
      Effect.gen(function* () {
        const where = yield* sessionHome
        const cwd = yield* elsewhere
        const environment = yield* ServeProcess.environmentIn(where.home)
        const serving = yield* ServeProcess.startServe(environment, ["--port", `${where.port}`])

        yield* ServeProcess.awaitRecord(where.home, where.port)

        const refused = yield* runAgentCli(["session", "stop", "--port", `${where.port}`], { home: where.home, cwd })

        expect(refused.exitCode).toBe(failed)
        expect(refused.stdout).toStartWith(`{"_tag":"SessionNotAdopted","port":${where.port},`)
        const stillRunning = yield* serving.handle.isRunning
        expect(stillRunning).toBe(true)
      }),
    processBudget,
  )

  it.live(
    "--pause with --resume exits 1 with ConflictingFlags before it looks for a session",
    () =>
      Effect.gen(function* () {
        const where = yield* sessionHome
        const cwd = yield* here

        const printed = yield* runAgentCli(["polling", "--pause", "--resume", "--port", `${where.port}`], {
          home: where.home,
          cwd,
        })

        expect(printed).toEqual({
          exitCode: failed,
          stdout: `{"_tag":"ConflictingFlags","flags":["--pause","--resume"]}\n`,
          stderr: "efftui: --pause and --resume cannot be used together\n",
        })
      }),
    processBudget,
  )
})

const updateWhere = (predicate: (update: DebuggerDomain.DebuggerUpdate) => boolean) =>
  DebugAuthority.use((authority) =>
    authority.changes.pipe(Stream.filter(predicate), Stream.runHead, Effect.flatMap(Effect.fromOption), Effect.orDie),
  )

const isPaused = (update: DebuggerDomain.DebuggerUpdate) =>
  DebuggerDomain.DebuggerState.guards.Paused(update.status.state)

const LeaseFile = Schema.Struct({
  instanceId: Schema.String,
  port: Schema.Int,
  consumer: Schema.Struct({ kind: Schema.String, name: Schema.String }),
  leaseToken: Schema.String,
})

describe("the debugger lease between agent commands", () => {
  it.live(
    "an old detach reply cannot retire beta's newer token across processes",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const where = yield* sessionHome
        const cwd = yield* here
        const debuggee = yield* spawnInspectable("node", "pausing-program.ts")

        yield* inSessionAt(
          where,
          Effect.gen(function* () {
            const authority = yield* DebugAuthority
            const endpoint = yield* SessionEndpoint
            const file = path.join(where.stateHome, "efftui", "sessions", `${where.port}.json`)

            const record = yield* fs
              .readFileString(file)
              .pipe(Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(SessionRecord))))

            const proxy = yield* holdDetachReply(endpoint.apiUrl)

            const forwarded = yield* Function.pipe(
              {
                ...record,
                apiUrl: proxy.apiUrl,
              },
              Schema.encodeEffect(Schema.fromJsonString(SessionRecord)),
            )

            yield* fs.writeFileString(file, forwarded)

            const as = (agent: string, ...args: ReadonlyArray<string>) =>
              runAgentCli(["debugger", ...args, "--port", `${where.port}`, "--agent", agent], { home: where.home, cwd })

            yield* authority.setAgentControl({ enabled: true, by: tuiConsumer })
            const alphaAttached = yield* as("alpha", "attach", debuggee.url.href)
            expect(alphaAttached.exitCode).toBe(succeeded)
            const oldDetach = yield* as("alpha", "detach").pipe(Effect.forkScoped)
            yield* proxy.detached

            const attached = yield* as("beta", "attach", debuggee.url.href)
            expect(attached.exitCode).toBe(succeeded)
            const beta = yield* Function.pipe(attached.stdout, decodeLine(AttachView))
            yield* updateWhere(isPaused)
            yield* proxy.release
            const lateDetach = yield* Fiber.join(oldDetach)
            expect(lateDetach.exitCode).toBe(succeeded)

            const maybeBetaLease = yield* storedLease(record, { kind: "agent", name: "beta" })
            expect(maybeBetaLease).toEqual(Option.some(beta.leaseToken))
            const betaResumed = yield* as("beta", "resume")
            expect(betaResumed).toEqual({ exitCode: succeeded, stdout: "", stderr: "" })
            const betaDetached = yield* as("beta", "detach")
            expect(betaDetached).toEqual({ exitCode: succeeded, stdout: "", stderr: "" })
            const afterDetach = yield* authority.status
            expect(Option.isNone(afterDetach.controller)).toBe(true)
          }),
        )
      }),
    processBudget,
  )

  for (const ending of ["revoked", "idle"] as const) {
    for (const [name, ...operands] of [["context"], ["object", "unused"]] as const) {
      it.live(
        `a ${name} read retires its token after ${ending}`,
        () =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            const where = yield* sessionHome
            const cwd = yield* here
            const debuggee = yield* spawnInspectable("node", "pausing-program.ts")

            yield* inSessionAt(
              where,
              Effect.gen(function* () {
                const authority = yield* DebugAuthority
                const session = yield* SessionEndpoint
                const consumer = { kind: "agent", name: "reader" } as const

                const as = (...args: ReadonlyArray<string>) =>
                  runAgentCli(["debugger", ...args, "--port", `${where.port}`, "--agent", consumer.name], {
                    home: where.home,
                    cwd,
                  })

                yield* authority.setAgentControl({ enabled: true, by: tuiConsumer })
                const attached = yield* as("attach", debuggee.url.href)
                expect(attached.exitCode).toBe(succeeded)
                const maybeKept = yield* storedLease({ ...session, log: "unused" }, consumer)
                expect(Option.isSome(maybeKept)).toBe(true)

                if (ending === "revoked") {
                  yield* authority.setAgentControl({ enabled: false, by: tuiConsumer })
                } else {
                  yield* updateWhere((update) => DebuggerDomain.DebuggerState.guards.Detached(update.status.state))
                }

                const printed = yield* as(name, ...operands)
                const failure = yield* Function.pipe(printed.stdout, decodeLine(DebuggerDomain.NotAttached))

                expect(printed.exitCode).toBe(failed)
                expect(Option.map(failure.lease, (lease) => lease.reason)).toMatchObject(
                  Option.some(
                    ending === "revoked"
                      ? DebuggerDomain.DetachReason.cases.AgentControlRevoked.make({})
                      : DebuggerDomain.DetachReason.cases.HolderIdle.make({ idleTimeout: Duration.seconds(1) }),
                  ),
                )
                const maybeRetired = yield* storedLease({ ...session, log: "unused" }, consumer)
                expect(maybeRetired).toEqual(Option.none())
                const leaseFiles = yield* fs.glob("**/*.json", { root: path.join(where.stateHome, "efftui", "leases") })
                expect(leaseFiles).toEqual([])
              }),
            ).pipe(Effect.provideService(AgentIdleTimeout, Duration.seconds(1)))
          }),
        processBudget,
      )
    }
  }

  it.live(
    "a failed fresh token save releases the lease and a later attach succeeds",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const where = yield* sessionHome
        const cwd = yield* here
        const debuggee = yield* spawnInspectable("node", "pausing-program.ts")

        yield* inSessionAt(
          where,
          Effect.gen(function* () {
            const authority = yield* DebugAuthority
            const session = yield* SessionEndpoint
            const directory = path.join(where.stateHome, "efftui", "leases", session.id)

            const as = (...args: ReadonlyArray<string>) =>
              runAgentCli(["debugger", ...args, "--port", `${where.port}`, "--agent", "writer"], {
                home: where.home,
                cwd,
              })

            yield* authority.setAgentControl({ enabled: true, by: tuiConsumer })
            yield* fs.makeDirectory(directory, { recursive: true })
            yield* Effect.acquireRelease(fs.chmod(directory, 0o500), () =>
              fs.chmod(directory, 0o700).pipe(Effect.orDie),
            )

            const printed = yield* as("attach", debuggee.url.href)
            expect(printed.exitCode).toBe(failed)

            const persistenceFailure = yield* Function.pipe(
              printed.stdout,
              decodeLine(CliErrors.LeasePersistenceFailed),
            )

            expect(persistenceFailure.save).toEqual(CliErrors.LeaseFileFailed.make({ operation: "write" }))
            expect(persistenceFailure.release).toEqual(CliErrors.LeaseReleaseOutcome.cases.Released.make({}))
            const released = yield* authority.status
            expect(DebuggerDomain.DebuggerState.guards.Detached(released.state)).toBe(true)
            expect(Option.isNone(released.controller)).toBe(true)

            yield* fs.chmod(directory, 0o700)
            const attached = yield* as("attach", debuggee.url.href)
            expect(attached.exitCode).toBe(succeeded)
            const detached = yield* as("detach")
            expect(detached.exitCode).toBe(succeeded)
          }),
        )
      }),
    processBudget,
  )

  for (const retained of [false, true]) {
    it.live(
      `interruption before token publication ${retained ? "retains the kept" : "releases the fresh"} lease`,
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const where = yield* sessionHome
          const cwd = yield* here
          const debuggee = yield* spawnInspectable("node", "pausing-program.ts")
          const entered = yield* Deferred.make<string>()
          const consumer = { kind: "agent", name: "writer" } as const
          const target = { port: Option.some(where.port), session: Option.none(), adopt: false, agent: consumer.name }

          const heldWrite = FileSystem.FileSystem.of({
            ...fs,
            link: Effect.fn("FileSystem.FileSystem.link")((from, to) =>
              Deferred.succeed(entered, from).pipe(Effect.andThen(Effect.never), Effect.andThen(fs.link(from, to))),
            ),
          })

          yield* inSessionAt(
            where,
            Effect.gen(function* () {
              const authority = yield* DebugAuthority
              const session = yield* SessionEndpoint
              const record = { ...session, log: "unused" }
              yield* authority.setAgentControl({ enabled: true, by: tuiConsumer })

              if (retained) {
                const printed = yield* runAgentCli(
                  ["debugger", "attach", debuggee.url.href, "--port", `${where.port}`, "--agent", consumer.name],
                  { home: where.home, cwd },
                )

                expect(printed.exitCode).toBe(succeeded)
              }

              const maybePrevious = yield* storedLease(record, consumer)

              const running = yield* attach(target, debuggee.url.href).pipe(
                Effect.provide(cliServices),
                Effect.provideService(FileSystem.FileSystem, heldWrite),
                Effect.forkScoped,
              )

              const temporary = yield* Deferred.await(entered)
              const saved = yield* fs.stat(temporary)
              expect(saved.mode & 0o777).toBe(0o600)

              yield* Fiber.interrupt(running)

              const exit = yield* Fiber.await(running)
              expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true)
              const status = yield* authority.status
              expect(Option.isSome(status.controller)).toBe(retained)
              expect(DebuggerDomain.DebuggerState.guards.Detached(status.state)).toBe(!retained)
              const maybeCurrent = yield* storedLease(record, consumer)
              expect(maybeCurrent).toEqual(maybePrevious)
              const temporaryExists = yield* fs.exists(temporary)
              expect(temporaryExists).toBe(false)
            }),
          ).pipe(
            Effect.provide(
              ConfigProvider.layer(
                ConfigProvider.fromUnknown({
                  HOME: where.home,
                  XDG_CONFIG_HOME: path.join(where.home, "config"),
                  XDG_STATE_HOME: where.stateHome,
                }),
              ),
            ),
          )
        }),
      processBudget,
    )
  }

  it.live(
    "debugger attach keeps the lease in a 0600 file that a later resume sends; another agent name does not; detach removes it",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const where = yield* sessionHome
        const cwd = yield* here
        const debuggee = yield* spawnInspectable("node", "pausing-program.ts")

        yield* inSessionAt(
          where,
          Effect.gen(function* () {
            const session = yield* SessionEndpoint
            const authority = yield* DebugAuthority
            const leaseRoot = path.join(where.stateHome, "efftui", "leases")

            const as = (agent: string, ...args: ReadonlyArray<string>) =>
              runAgentCli(["debugger", ...args, "--port", `${where.port}`, "--agent", agent], { home: where.home, cwd })

            yield* authority.setAgentControl({ enabled: true, by: tuiConsumer })

            const attached = yield* as("claude", "attach", debuggee.url.href)
            const attachView = yield* Function.pipe(attached.stdout, decodeLine(AttachView))
            const names = yield* fs.glob("**/*.json", { root: leaseRoot })
            expect(names).toHaveLength(1)
            const name = yield* Function.pipe(names, Array.head, Effect.fromOption)
            const leaseFile = path.join(leaseRoot, name)
            const kept = yield* fs.readFileString(leaseFile).pipe(Effect.flatMap(decodeLine(LeaseFile)))
            const { mode } = yield* fs.stat(leaseFile)

            yield* updateWhere(isPaused)

            const stranger = yield* as("other", "resume")
            const resumed = yield* as("claude", "resume")
            const detached = yield* as("claude", "detach")
            const leftBehind = yield* fs.exists(leaseFile)
            const after = yield* authority.status

            expect(attached.exitCode).toBe(succeeded)
            expect(kept).toEqual({
              instanceId: session.id,
              port: where.port,
              consumer: { kind: "agent", name: "claude" },
              leaseToken: attachView.leaseToken,
            })
            expect(mode & 0o777).toBe(0o600)
            expect(stranger.exitCode).toBe(failed)
            const refusal = yield* Function.pipe(stranger.stdout, decodeLine(DebuggerDomain.LeaseHeld))
            expect(refusal).toMatchObject({
              holder: { kind: "agent", name: "claude" },
            })
            expect(resumed).toEqual({ exitCode: succeeded, stdout: "", stderr: "" })
            expect(detached).toEqual({ exitCode: succeeded, stdout: "", stderr: "" })
            expect(leftBehind).toBe(false)
            expect(DebuggerDomain.DebuggerState.guards.Detached(after.state)).toBe(true)
          }),
        )
      }),
    debuggeeTestTimeout * 3,
  )

  it.live(
    "a debugger command removes the lease files of gone instances and keeps those of live ones",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const where = yield* sessionHome
        const cwd = yield* here
        const leases = path.join(where.stateHome, "efftui", "leases")
        const otherPort = where.port + 1

        yield* inSessionAt(
          where,
          Effect.gen(function* () {
            const session = yield* SessionEndpoint

            const record = yield* fs
              .readFileString(path.join(where.stateHome, "efftui", "sessions", `${where.port}.json`))
              .pipe(Effect.flatMap(Schema.decodeEffect(Schema.fromJsonString(SessionRecord))))

            const other = { ...record, id: Api.InstanceId.make("other-live"), port: otherPort }
            const encoded = yield* Function.pipe(other, Schema.encodeEffect(Schema.fromJsonString(SessionRecord)))

            yield* fs.writeFileString(path.join(where.stateHome, "efftui", "sessions", `${otherPort}.json`), encoded)
            const consumer = { kind: "agent", name: "cli" } as const

            for (const kept of [
              record,
              { ...record, id: Api.InstanceId.make("replaced") },
              other,
              { ...record, id: Api.InstanceId.make("unregistered"), port: otherPort + 1 },
            ]) {
              yield* storeLease(kept, consumer, DebuggerDomain.LeaseToken.make("token"))
            }

            const printed = yield* runAgentCli(["debugger", "--port", `${where.port}`], { home: where.home, cwd })

            expect(printed.exitCode).toBe(succeeded)
            const instances = yield* fs.readDirectory(leases)
            expect(instances.toSorted()).toEqual([session.id, "other-live"].toSorted())
          }),
        )
      }),
    processBudget,
  )
})

describe("the working directory a session contains", () => {
  it.effect("is the session's directory or one inside it, by whole path segments", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path

      expect(isWithin({ path, sessionCwd: "/home/someone/shop", directory: "/home/someone/shop" })).toBe(true)
      expect(isWithin({ path, sessionCwd: "/home/someone/shop", directory: "/home/someone/shop/src/payment" })).toBe(
        true,
      )
      expect(isWithin({ path, sessionCwd: "/home/someone/shop/", directory: "/home/someone/shop" })).toBe(true)
      expect(isWithin({ path, sessionCwd: "/home/someone/shop", directory: "/home/someone/shopfront" })).toBe(false)
      expect(isWithin({ path, sessionCwd: "/home/someone/shop", directory: "/home/someone" })).toBe(false)
    }),
  )
})
