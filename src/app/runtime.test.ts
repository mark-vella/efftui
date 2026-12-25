import { describe, expect, spyOn } from "bun:test"
import * as Array from "effect/Array"
import * as Clock from "effect/Clock"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import type * as Predicate from "effect/Predicate"
import * as Ref from "effect/Ref"
import * as Schedule from "effect/Schedule"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as String from "effect/String"
import * as Socket from "effect/socket/Socket"
import * as TestClock from "effect/testing/TestClock"
import * as TestConsole from "effect/testing/TestConsole"

import { BunServices } from "@effect/platform-bun"
import * as DebugAuthority from "@efftui/debugger/DebugAuthority.ts"
import { layerWebSocketConstructor } from "@efftui/devtools/bun-websocket-client.ts"
import * as BunWebSocketServer from "@efftui/devtools/bun-websocket-server.ts"
import * as DevToolsClients from "@efftui/devtools/clients.ts"
import { ServerStatus, Telemetry } from "@efftui/devtools/domain.ts"
import { spansFromEveryClient } from "@efftui/serve/session.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import { appConfigTestLayer, appLayerWith } from "@efftui/testing/app-layer.ts"
import { it, testEffect } from "@efftui/testing/effect-test.ts"
import { freePort } from "@efftui/testing/free-port.ts"
import { sendRawSpans } from "@efftui/testing/raw-client.ts"
import { SpanStore, spanStoreLayer } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import * as TracerFixtures from "@efftui/tracer/fixtures.ts"

import { appLayer } from "./runtime.ts"

const itWithFiles = testEffect(BunServices.layer)

const recordingTerminal = terminalRecordingLayer(Ref.makeUnsafe<ReadonlyArray<string>>([]))

const onAppLayer = Effect.fnUntraced(function* <A, E>(
  program: (logFile: string) => Effect.Effect<A, E, DevToolsClients.DevToolsClients>,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const stateHome = yield* fs.makeTempDirectoryScoped()
  const environment = ConfigProvider.layer(ConfigProvider.fromUnknown({ XDG_STATE_HOME: stateHome }))

  return yield* program(path.join(stateHome, "efftui", "log", "tui.log")).pipe(
    Effect.provide(appLayer(recordingTerminal).pipe(Layer.provideMerge(environment))),
  )
}, Effect.scoped)

const connectApp = (url: string) =>
  Socket.makeWebSocket(url).pipe(
    Effect.flatMap((socket) => socket.reader),
    Effect.provide(layerWebSocketConstructor),
  )

const logFileOnceItHas = (logFile: string, message: string) =>
  FileSystem.FileSystem.use((fs) => fs.readFileString(logFile)).pipe(
    Effect.orElseSucceed(() => ""),
    Effect.repeat({
      until: (contents) => contents.includes(message),
      schedule: Schedule.spaced("100 millis"),
      times: 30,
    }),
    Effect.provide(BunServices.layer),
  )

itWithFiles.live("services running on the app layer log to the state file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const stateHome = yield* fs.makeTempDirectoryScoped()
    const environment = ConfigProvider.layer(ConfigProvider.fromUnknown({ XDG_STATE_HOME: stateHome }))

    yield* Effect.logWarning("client went away").pipe(
      Effect.provide(appLayer(recordingTerminal).pipe(Layer.provideMerge(environment))),
    )

    const contents = yield* fs.readFileString(path.join(stateHome, "efftui", "log", "tui.log"))
    const lines = String.split(contents.trim(), "\n")

    expect(lines).toEqual(
      expect.arrayContaining([expect.stringMatching(/ level=WARN fiber=#\d+ message="client went away"$/)]),
    )
  }),
)

itWithFiles.live(
  "the DevTools server logs its status from a fiber it starts while built, to the state file and not the terminal",
  () =>
    Effect.gen(function* () {
      const consoleSpies = yield* Effect.acquireRelease(
        Effect.sync(() => [spyOn(console, "log"), spyOn(console, "error"), spyOn(console, "warn")]),
        (spies) => Effect.sync(() => Array.forEach(spies, (spy) => spy.mockRestore())),
      )

      const contents = yield* onAppLayer((logFile) =>
        Effect.gen(function* () {
          const clients = yield* DevToolsClients.DevToolsClients

          yield* clients.start(0)

          return yield* logFileOnceItHas(logFile, "DevTools server listening")
        }),
      )

      const logLines = yield* TestConsole.logLines
      const errorLines = yield* TestConsole.errorLines
      const terminalWrites = [...Array.flatMap(consoleSpies, (spy) => spy.mock.calls), ...logLines, ...errorLines]

      expect(contents).toMatch(/ level=INFO fiber=#\d+ message="DevTools server listening" port=\d+\n/)
      expect(terminalWrites).toEqual([])
    }),
)

itWithFiles.live("a failed start is logged at ERROR with Bun's reason for the port", () =>
  Effect.gen(function* () {
    const outcome = yield* onAppLayer((logFile) =>
      Effect.gen(function* () {
        const clients = yield* DevToolsClients.DevToolsClients
        const occupied = yield* BunWebSocketServer.make(0)
        const port = occupied.address.port

        yield* Effect.flip(clients.start(port))

        const contents = yield* logFileOnceItHas(logFile, "DevTools server failed")

        return { port, contents }
      }).pipe(Effect.scoped),
    )

    const failedLine = outcome.contents.split("\n").find((line) => line.includes("DevTools server failed"))

    expect(failedLine).toMatch(
      / level=ERROR fiber=#\d+ message="DevTools server failed" cause="SocketServerError: Open/,
    )
    expect(failedLine).toContain(`Failed to start server. Is port ${outcome.port} in use?`)
    expect(failedLine).toEndWith(` port=${outcome.port}`)
  }),
)

itWithFiles.live("the app serves on 34437, the VS Code extension's default port", () =>
  Effect.gen(function* () {
    const port = yield* onAppLayer(() => Effect.service(DevToolsClients.ServerPort))

    expect(port).toBe(34_437)
  }),
)

it.live("the DevTools server binds the host and port from the config, and only that host", () =>
  Effect.gen(function* () {
    const port = yield* freePort

    const outcome = yield* Effect.gen(function* () {
      const clients = yield* DevToolsClients.DevToolsClients
      const configuredPort = yield* DevToolsClients.ServerPort

      yield* clients.start(configuredPort)
      yield* connectApp(`ws://127.0.0.2:${port}/`)

      const maybeConnected = yield* clients.clients.pipe(
        Stream.filter((view) => view.clients.length === 1),
        Stream.runHead,
        Effect.timeout("5 seconds"),
      )

      const refused = yield* Effect.flip(connectApp(`ws://127.0.0.1:${port}/`))

      return { connectedClients: Option.map(maybeConnected, (view) => view.clients.length), refused: refused.message }
    }).pipe(Effect.scoped, Effect.provide(appLayerWith(appConfigTestLayer({ server: { host: "127.0.0.2", port } }))))

    expect(outcome).toEqual({ connectedClients: Option.some(1), refused: "An error occurred during Open" })
  }),
)

it.effect("an agent holding the debugger is detached after the config file's debugger.agentIdleTimeout", () =>
  Effect.gen(function* () {
    const authority = yield* DebugAuthority.DebugAuthority
    yield* authority.setAgentControl({ enabled: true, by: tuiConsumer })
    yield* authority.acquire({ kind: "agent", name: "claude" })

    yield* TestClock.adjust(Duration.seconds(59))
    const beforeBound = yield* authority.status
    yield* TestClock.adjust(Duration.seconds(1))

    const maybeEnded = yield* authority.changes.pipe(
      Stream.filter((event) => DebugAuthority.DebuggerChange.guards.LeaseEnded(event.change)),
      Stream.runHead,
    )

    expect(Option.isSome(beforeBound.controller)).toBe(true)
    expect(Option.map(maybeEnded, (event) => event.change)).toEqual(
      Option.some(
        DebugAuthority.DebuggerChange.cases.LeaseEnded.make({
          holder: { kind: "agent", name: "claude" },
          reason: DebugAuthority.DetachReason.cases.HolderIdle.make({ idleTimeout: Duration.seconds(60) }),
        }),
      ),
    )
  }).pipe(Effect.provide(appLayerWith(appConfigTestLayer({ debugger: { agentIdleTimeout: 60 } })))),
)

type Hold = {
  readonly at: Predicate.Predicate<Telemetry>
  readonly reached: Deferred.Deferred<void>
  readonly release: Deferred.Deferred<void>
}

const holdAt = (at: Predicate.Predicate<Telemetry>) =>
  Effect.all({ reached: Deferred.make<void>(), release: Deferred.make<void>() }, { concurrency: 1 }).pipe(
    Effect.map((signals): Hold => ({ at, reached: signals.reached, release: signals.release })),
  )

const reportOf = (spanId: string) =>
  Telemetry.$match({ Reported: (report) => report.message.spanId === spanId, Departed: () => false })

const storeHeldAt = (hold: Hold) =>
  Layer.effect(
    SpanStore,
    SpanStore.useSync((store) =>
      SpanStore.of({
        ...store,
        ingest: Effect.fn("SpanStore.ingest")((telemetry: Telemetry) =>
          Effect.when(
            Deferred.succeed(hold.reached, undefined).pipe(Effect.andThen(Deferred.await(hold.release))),
            Effect.sync(() => hold.at(telemetry)),
          ).pipe(Effect.andThen(store.ingest(telemetry))),
        ),
      }),
    ),
  ).pipe(Layer.provide(spanStoreLayer))

const spansFromClientsHeldAt = (hold: Hold) =>
  spansFromEveryClient.pipe(
    Layer.provideMerge(Layer.mergeAll(storeHeldAt(hold), DevToolsClients.devToolsClientsLayer)),
    Layer.provideMerge(Logger.layer([])),
  )

function firstWhere<A, B extends A>(stream: Stream.Stream<A>, refinement: Predicate.Refinement<A, B>): Effect.Effect<B>
function firstWhere<A>(stream: Stream.Stream<A>, predicate: Predicate.Predicate<A>): Effect.Effect<A>
function firstWhere<A>(stream: Stream.Stream<A>, predicate: Predicate.Predicate<A>) {
  return stream.pipe(Stream.filter(predicate), Stream.runHead, Effect.flatMap(Effect.fromOption), Effect.orDie)
}

const describeStatus = SpanTree.SpanStatus.$match({
  External: () => "external",
  Running: () => "running",
  LastSeen: () => "last seen",
  Ended: () => "ended",
})

const statusOf = (tree: SpanTree.SpanTree, spanId: string) =>
  Option.map(SpanTree.find(tree, spanId), (node) => describeStatus(SpanTree.status(node)))

const lastSeenAt = (tree: SpanTree.SpanTree, spanId: string) =>
  SpanTree.find(tree, spanId).pipe(
    Option.map(SpanTree.status),
    Option.flatMap(Option.liftPredicate(SpanTree.SpanStatus.$is("LastSeen"))),
    Option.map((status) => status.lastSeenAt),
  )

const treeWhere = (predicate: Predicate.Predicate<SpanTree.SpanTree>) =>
  SpanStore.use((store) => firstWhere(store.changes, predicate))

const listeningPort = DevToolsClients.DevToolsClients.use((clients) =>
  clients.start(0).pipe(
    Effect.andThen(firstWhere(clients.status, ServerStatus.$is("Listening"))),
    Effect.map((listening) => listening.port),
  ),
)

const running = (spanId: string) =>
  TracerFixtures.spanJson({ spanId, name: spanId, status: TracerFixtures.startedAt("1000") })

const runningUnder = (parentId: string, spanId: string) =>
  TracerFixtures.spanJson({
    spanId,
    name: spanId,
    status: TracerFixtures.startedAt("1000"),
    parent: TracerFixtures.someParent(running(parentId)),
  })

describe("spansFromEveryClient", () => {
  it.live(
    "a departure reaches the store while the reports wait behind a held span, and survives 4,200 later reports",
    () =>
      Effect.gen(function* () {
        const hold = yield* holdAt(reportOf("hold"))

        yield* Effect.gen(function* () {
          const clients = yield* DevToolsClients.DevToolsClients
          const port = yield* listeningPort
          const testScope = yield* Effect.scope
          const goneScope = yield* Scope.fork(testScope)

          const floodSeen = yield* Effect.forkScoped(firstWhere(clients.reports, reportOf("flood-last")))

          const flood = Array.makeBy(4200, (index) =>
            runningUnder("hold", index === 4199 ? "flood-last" : `flood-${index}`),
          )

          yield* sendRawSpans(port, "gone-app", [running("gone")]).pipe(Scope.provide(goneScope))
          yield* treeWhere((tree) => Option.isSome(SpanTree.find(tree, "gone")))
          yield* sendRawSpans(port, "busy-app", [running("hold")])
          yield* Deferred.await(hold.reached)
          yield* Scope.close(goneScope, Exit.void)

          const whileHeld = yield* treeWhere((tree) => Equal.equals(statusOf(tree, "gone"), Option.some("last seen")))

          yield* sendRawSpans(port, "flood-app", flood)
          yield* Fiber.join(floodSeen)
          yield* Deferred.succeed(hold.release, undefined)

          const released = yield* treeWhere((tree) => Option.isSome(SpanTree.find(tree, "flood-last")))

          expect(statusOf(whileHeld, "hold")).toEqual(Option.none())
          expect(Array.map(["gone", "hold", "flood-last"], (spanId) => statusOf(released, spanId))).toEqual([
            Option.some("last seen"),
            Option.some("running"),
            Option.some("running"),
          ])
        }).pipe(Effect.provide(spansFromClientsHeldAt(hold)))
      }),
  )

  it.live("a span stops at the time its client left, however late the store takes the departure", () =>
    Effect.gen(function* () {
      const hold = yield* holdAt(Telemetry.$is("Departed"))

      yield* Effect.gen(function* () {
        const clients = yield* DevToolsClients.DevToolsClients
        const port = yield* listeningPort
        const testScope = yield* Effect.scope
        const goneScope = yield* Scope.fork(testScope)

        const published = yield* Effect.forkScoped(firstWhere(clients.departures, Function.constTrue))

        yield* sendRawSpans(port, "gone-app", [running("gone")]).pipe(Scope.provide(goneScope))
        yield* treeWhere((tree) => Option.isSome(SpanTree.find(tree, "gone")))
        yield* Scope.close(goneScope, Exit.void)

        const departure = yield* Fiber.join(published)

        yield* Deferred.await(hold.reached)

        const releasedAt = yield* Clock.currentTimeNanos.pipe(
          Effect.repeat({
            until: (now) => now - departure.at >= 100_000_000n,
            schedule: Schedule.spaced("5 millis"),
          }),
        )

        yield* Deferred.succeed(hold.release, undefined)

        const tree = yield* treeWhere((current) => Equal.equals(statusOf(current, "gone"), Option.some("last seen")))

        expect(lastSeenAt(tree, "gone")).toEqual(Option.some(departure.at))
        expect(releasedAt - departure.at).toBeGreaterThanOrEqual(100_000_000n)
      }).pipe(Effect.provide(spansFromClientsHeldAt(hold)))
    }),
  )

  it.live("stopping the server completes while the store takes neither reports nor departures", () =>
    Effect.gen(function* () {
      const hold = yield* holdAt(Function.constTrue)

      yield* Effect.gen(function* () {
        const clients = yield* DevToolsClients.DevToolsClients
        const port = yield* listeningPort
        const testScope = yield* Effect.scope
        const goneScope = yield* Scope.fork(testScope)

        const departed = yield* Effect.forkScoped(firstWhere(clients.departures, Function.constTrue))

        yield* sendRawSpans(port, "gone-app", [running("gone")]).pipe(Scope.provide(goneScope))
        yield* Deferred.await(hold.reached)
        yield* Scope.close(goneScope, Exit.void)
        yield* Fiber.join(departed)
        yield* sendRawSpans(port, "staying-app", [running("staying")])

        const maybeStopped = yield* clients.stop.pipe(Effect.timeoutOption("2 seconds"))
        const view = yield* firstWhere(clients.clients, Function.constTrue)

        expect(maybeStopped).toEqual(Option.some(undefined))
        expect(view.clients).toEqual([])
      }).pipe(Effect.provide(spansFromClientsHeldAt(hold)))
    }),
  )
})
