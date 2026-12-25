import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Cause from "effect/Cause"
import * as Context from "effect/Context"
import * as DateTime from "effect/DateTime"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Ref from "effect/Ref"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as DevTools from "effect/devtools/DevTools"
import * as SocketServer from "effect/socket/SocketServer"
import * as TestClock from "effect/testing/TestClock"
import * as TestHost from "effect/ui/testing/TestHost"

import { ServerView } from "@efftui/clients/server-view.ts"
import * as CommandRequests from "@efftui/commands/CommandRequests.ts"
import { demo } from "@efftui/demo/program.ts"
import * as BunWebSocketServer from "@efftui/devtools/bun-websocket-server.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import * as DevToolsDomain from "@efftui/devtools/domain.ts"
import type { CommandId } from "@efftui/keymap/keybind.ts"
import { RemoteSession, serverStatusOf } from "@efftui/remote/RemoteSession.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { SessionRevision } from "@efftui/session/writes.ts"
import * as TestComponent from "@efftui/testing/component.ts"
import { it, testEffect } from "@efftui/testing/effect-test.ts"
import { freePort } from "@efftui/testing/free-port.ts"
import { withLogLines } from "@efftui/testing/log-lines.ts"
import { appLayersOn } from "@efftui/testing/remote-session.ts"

import { ClientsPane } from "./ClientsPane.ts"
import type { ClientsModel } from "./ClientsPane.ts"
import * as State from "./state.ts"

const itWithHost = testEffect(TestComponent.componentHost)

const mountPane = TestHost.mount(ClientsPane, { focus: "main", active: true })

type MountedPane = Effect.Success<typeof mountPane>

const listeningPort = (model: ClientsModel) =>
  ServerView.match(model.server, {
    Initializing: () => Option.none<number>(),
    Stopped: () => Option.none<number>(),
    Starting: () => Option.none<number>(),
    Listening: (status) => Option.some(status.port),
    Failed: () => Option.none<number>(),
  })

const isListening = (model: ClientsModel) => Option.isSome(listeningPort(model))

const isIdle = (model: ClientsModel) => model.writes === 0

const isToggling = (model: ClientsModel) => model.writes === 1

const withClients = (count: number) => (model: ClientsModel) => model.clients.length === count

const namesOf = (model: ClientsModel) => Array.map(model.clients, (client): string => client.name)

const startServer = Effect.fnUntraced(function* (pane: MountedPane) {
  yield* TestComponent.press("server.toggle")

  const listening = yield* TestComponent.reach(pane, (model) => isListening(model) && isIdle(model))

  return Option.getOrElse(listeningPort(listening), () => 0)
})

const writesMade = SessionWrites.use((writes) => writes.current).pipe(Effect.map((state): number => state.revision))

const writesMadeAfter = Effect.fnUntraced(function* (pane: MountedPane, commands: ReadonlyArray<CommandId>) {
  yield* TestComponent.press(...commands)
  yield* TestComponent.reach(pane, isIdle)

  return yield* writesMade
})

const connectDemo = (port: number, name: string) =>
  demo.pipe(Effect.provide(DevTools.layer(`ws://localhost:${port}/?name=${name}`)), Effect.forkScoped)

const portIsBound = (port: number) =>
  BunWebSocketServer.make(port).pipe(
    Effect.scoped,
    Effect.as(false),
    Effect.orElseSucceed(() => true),
  )

const statusLabel = DevToolsDomain.ServerStatus.$match({
  Stopped: () => "stopped",
  Starting: (status) => `starting on ${status.port}`,
  Listening: (status) => `listening on ${status.port}`,
  Failed: (status) => `failed on ${status.port}`,
})

const recordStatusChanges = Effect.gen(function* () {
  const clients = yield* DevToolsClients
  const recorded = yield* Queue.unbounded<string>()
  const maybeRemote = yield* Effect.serviceOption(RemoteSession)

  const statuses = Option.match(maybeRemote, {
    onNone: () => clients.status,
    onSome: (session) =>
      Stream.unwrap(session.client.events.subscribe({ headers: {}, query: {} })).pipe(
        Stream.filter((event) => event.type === "session.snapshot" || event.type === "ingest.status"),
        Stream.map((event) =>
          serverStatusOf(event.type === "session.snapshot" ? event.info.ingestStatus : event.ingestStatus),
        ),
        Stream.orDie,
      ),
  })

  yield* statuses.pipe(
    Stream.runForEach((status) => Queue.offer(recorded, statusLabel(status))),
    Effect.forkScoped,
  )
  yield* Queue.take(recorded)

  return (count: number) => Effect.replicateEffect(Queue.take(recorded), count).pipe(Effect.timeout("3 seconds"))
})

const ToggleBursts = [2, 3, 1, 4, 6, 5, 2, 3, 1, 6, 4, 2, 5, 3, 2, 1, 6, 5, 4, 3]

type BurstOutcome = {
  readonly toggles: number
  readonly statusChanges: ReadonlyArray<string>
  readonly server: ServerView
  readonly portBound: boolean
}

const expectedBurstOutcomes = (port: number) =>
  Array.zipWith(
    ToggleBursts,
    Array.scan(ToggleBursts, 0, (sent, toggles) => sent + toggles),
    (toggles, sentBefore): BurstOutcome => {
      const running = (sentBefore + toggles) % 2 === 1

      return {
        toggles,
        statusChanges: Array.flatMap(Array.range(sentBefore, sentBefore + toggles - 1), (sent) =>
          sent % 2 === 1 ? ["stopped"] : [`starting on ${port}`, `listening on ${port}`],
        ),
        server: running ? ServerView.cases.Listening.make({ port }) : ServerView.cases.Stopped.make({}),
        portBound: running,
      }
    },
  )

const pauseAfterToggle = (round: number, toggle: number) =>
  round % 2 === 0 ? Effect.void : Effect.sleep((round + toggle) % 4)

const playBurst =
  (pane: MountedPane, port: number, statusChanges: Effect.Success<typeof recordStatusChanges>) =>
  (expected: BurstOutcome, round: number) =>
    Effect.gen(function* () {
      yield* Effect.forEach(
        Array.range(1, expected.toggles),
        (toggle) => TestComponent.press("server.toggle").pipe(Effect.andThen(pauseAfterToggle(round, toggle))),
        { concurrency: 1, discard: true },
      )

      yield* TestComponent.reach(pane, isIdle)

      const changes = yield* statusChanges(expected.statusChanges.length).pipe(
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
      )

      const settled = yield* TestComponent.reach(
        pane,
        (model) => isIdle(model) && Equal.equals(model.server, expected.server),
      ).pipe(
        Effect.timeout("1 second"),
        Effect.orElseSucceed(() => TestComponent.modelOf(pane)),
      )

      const portBound = yield* portIsBound(port)

      const outcome: BurstOutcome = {
        toggles: expected.toggles,
        statusChanges: changes,
        server: settled.server,
        portBound,
      }

      return { expected, outcome }
    })

const arrived = (second: number) => (model: ClientsModel) =>
  Option.exists(Array.head(model.log), (entry) => DateTime.toEpochMillis(entry.at) === second * 1000)

const client = (id: number, name: string, connectedAtSecond: number): DevToolsDomain.ClientInfo => ({
  id: DevToolsDomain.ClientId.make(id),
  name: DevToolsDomain.ClientName.make(name),
  connectedAt: DateTime.makeUnsafe(connectedAtSecond * 1000),
})

const portInUse = (port: number) =>
  Cause.fail(
    new SocketServer.SocketServerError({
      reason: new SocketServer.SocketServerOpenError({
        cause: new Error(`Failed to start server. Is port ${port} in use?`),
      }),
    }),
  )

const logLine = (entry: State.LogEntry) =>
  `${DateTime.toEpochMillis(entry.at) / 1000}s ${State.ConnectionEvent.match(entry.event, {
    ServerListening: (event) => `server listening on ${event.port}`,
    ServerStopped: () => "server stopped",
    ServerFailed: (event) => `server failed on ${event.port}`,
    ClientConnected: (connected) => `${connected.client.name} connected`,
    ClientDisconnected: (disconnected) => `${disconnected.client.name} disconnected`,
    ClientActivated: (activated) => `${activated.client.name} made active`,
  })}`

const logLength = (maybePane: Option.Option<MountedPane>, entries: number) =>
  Option.match(maybePane, {
    onNone: () => Effect.void,
    onSome: (running) => TestComponent.reach(running, (model) => model.log.length === entries).pipe(Effect.asVoid),
  })

for (const { where, on: appLayerOn, collectsHere } of appLayersOn) {
  const paneLayerOn = (port: number) => Layer.provideMerge(TestComponent.componentHost, appLayerOn(port))

  describe(where, () => {
    const itWithApp = testEffect(paneLayerOn(0))

    const togglesHeldUntil = (gate: Deferred.Deferred<void>, port: number) =>
      Layer.effect(
        SessionWrites,
        Effect.gen(function* () {
          const writes = yield* SessionWrites

          return SessionWrites.of({
            ...writes,
            toggleServer: Effect.fn("SessionWrites.toggleServer")(function* (consumer) {
              yield* Deferred.await(gate)

              return yield* writes.toggleServer(consumer)
            }),
          })
        }),
      ).pipe(Layer.provideMerge(paneLayerOn(port)))

    const toggleTwiceOverlapping = Effect.fnUntraced(function* (port: number, statusChangeCount: number) {
      const gate = yield* Deferred.make<void>()

      return yield* Effect.gen(function* () {
        const pane = yield* mountPane
        const statusChanges = yield* recordStatusChanges

        yield* TestComponent.press("server.toggle")
        yield* TestComponent.reach(pane, isToggling)
        yield* TestComponent.press("server.toggle")
        yield* TestComponent.reach(pane, (model) => model.writes === 2)
        yield* Deferred.succeed(gate, undefined)
        yield* TestComponent.reach(pane, isIdle)

        const changes = yield* statusChanges(statusChangeCount)
        const portBound = yield* portIsBound(port)

        return { changes, portBound }
      }).pipe(Effect.scoped, Effect.provide(togglesHeldUntil(gate, port)))
    })

    describe("clients pane", () => {
      itWithApp.live("toggle starts the server on the injected port and toggle again stops it", () =>
        Effect.gen(function* () {
          const pane = yield* mountPane
          const initial = TestComponent.modelOf(pane).server
          const port = yield* startServer(pane)
          const listening = TestComponent.modelOf(pane).server

          yield* TestComponent.press("server.toggle")

          const stopped = yield* TestComponent.reach(pane, (model) => ServerView.guards.Stopped(model.server))

          expect(initial).toEqual(ServerView.cases.Initializing.make({}))
          expect(port).toBeGreaterThan(0)
          expect(listening).toEqual(ServerView.cases.Listening.make({ port }))
          expect(stopped.server).toEqual(ServerView.cases.Stopped.make({}))
        }),
      )

      itWithApp.live("a demo app appears under its URL name and becomes active, and disconnecting it clears both", () =>
        Effect.gen(function* () {
          const pane = yield* mountPane
          const port = yield* startServer(pane)
          const app = yield* connectDemo(port, "demo-app")
          const connected = yield* TestComponent.reach(pane, withClients(1))

          yield* Fiber.interrupt(app)

          const disconnected = yield* TestComponent.reach(pane, withClients(0))

          expect(namesOf(connected)).toEqual(["demo-app"])
          expect(connected.active).toEqual(Option.some(DevToolsDomain.ClientId.make(1)))
          expect(disconnected.clients).toEqual([])
          expect(disconnected.active).toEqual(Option.none())
        }),
      )

      itWithApp.live("activate selects the client under the cursor", () =>
        Effect.gen(function* () {
          const pane = yield* mountPane
          const port = yield* startServer(pane)

          yield* connectDemo(port, "first")
          yield* TestComponent.reach(pane, withClients(1))
          yield* connectDemo(port, "second")

          const before = yield* TestComponent.reach(pane, withClients(2))

          yield* TestComponent.press("client.next", "client.select")

          const after = yield* TestComponent.reach(pane, (model) =>
            Option.contains(model.active, DevToolsDomain.ClientId.make(2)),
          )

          expect(namesOf(before)).toEqual(["first", "second"])
          expect(before.active).toEqual(Option.some(DevToolsDomain.ClientId.make(1)))
          expect(after.cursor).toBe(1)
          expect(after.active).toEqual(Option.some(DevToolsDomain.ClientId.make(2)))
        }),
      )

      if (collectsHere) {
        itWithApp.live("starting the server and activating a client are shared writes the TUI makes and logs", () =>
          Effect.gen(function* () {
            const { result, lines } = yield* withLogLines(
              Effect.gen(function* () {
                const pane = yield* mountPane
                const port = yield* startServer(pane)

                yield* connectDemo(port, "first")
                yield* TestComponent.reach(pane, withClients(1))
                yield* connectDemo(port, "second")
                yield* TestComponent.reach(pane, withClients(2))
                yield* TestComponent.press("client.next", "client.select")
                yield* TestComponent.reach(
                  pane,
                  (model) => Option.contains(model.active, DevToolsDomain.ClientId.make(2)) && isIdle(model),
                )

                const writes = yield* SessionWrites.use((sessionWrites) => sessionWrites.current)

                return { port, writes }
              }).pipe(Effect.scoped),
            )

            expect([
              result.writes.revision,
              Option.map(result.writes.last, (last) => ({ consumer: last.consumer, write: last.write })),
            ]).toEqual([
              SessionRevision.make(2),
              Option.some({ consumer: { kind: "tui", name: `efftui@${process.pid}` }, write: "SelectClient" }),
            ])
            expect(Array.filter(lines, (line) => line.includes('message="Shared write"'))).toEqual([
              `level=INFO message="Shared write" session.write=StartServer session.consumer=tui:efftui@${process.pid} session.revision=1 port=0`,
              `level=INFO message="Shared write" session.write=SelectClient session.consumer=tui:efftui@${process.pid} session.revision=2 clientId=2 previousClientId=1`,
            ])
          }),
        )
      }

      itWithApp.live("the cursor stops at the last client and at the first, so activate still finds a client", () =>
        Effect.gen(function* () {
          const pane = yield* mountPane
          const port = yield* startServer(pane)

          yield* connectDemo(port, "first")
          yield* TestComponent.reach(pane, withClients(1))
          yield* connectDemo(port, "second")
          yield* TestComponent.reach(pane, withClients(2))

          yield* TestComponent.press("client.next", "client.next", "client.select")

          const pastLast = yield* TestComponent.reach(pane, (model) =>
            Option.contains(model.active, DevToolsDomain.ClientId.make(2)),
          )

          yield* TestComponent.press("client.prev", "client.prev", "client.select")

          const pastFirst = yield* TestComponent.reach(pane, (model) =>
            Option.contains(model.active, DevToolsDomain.ClientId.make(1)),
          )

          expect({ pastLast: pastLast.cursor, pastFirst: pastFirst.cursor }).toEqual({
            pastLast: 1,
            pastFirst: 0,
          })
        }),
      )

      itWithApp.live("a client activated in the same read as another activation is ignored", () =>
        Effect.gen(function* () {
          const pane = yield* mountPane
          const port = yield* startServer(pane)

          yield* connectDemo(port, "first")
          yield* TestComponent.reach(pane, withClients(1))
          yield* connectDemo(port, "second")
          yield* TestComponent.reach(pane, withClients(2))

          const before = yield* writesMade
          const after = yield* writesMadeAfter(pane, ["client.next", "client.select", "client.prev", "client.select"])

          expect(after - before).toBe(1)

          const settled = yield* TestComponent.reach(pane, (model) =>
            Option.contains(model.active, DevToolsDomain.ClientId.make(2)),
          )

          expect(settled.cursor).toBe(0)
        }),
      )

      itWithApp.live("a stop in the same read as a start is ignored, and the server listens", () =>
        Effect.gen(function* () {
          const pane = yield* mountPane
          const writes = yield* writesMadeAfter(pane, ["server.start", "server.stop"])

          expect(writes).toBe(1)

          yield* TestComponent.reach(pane, isListening)
        }),
      )

      itWithApp.live(
        "when the client under the cursor leaves, the cursor steps back onto the last remaining client",
        () =>
          Effect.gen(function* () {
            const pane = yield* mountPane
            const port = yield* startServer(pane)

            yield* connectDemo(port, "first")
            yield* TestComponent.reach(pane, withClients(1))

            const second = yield* connectDemo(port, "second")

            yield* TestComponent.reach(pane, withClients(2))
            yield* TestComponent.press("client.next")
            yield* TestComponent.reach(pane, (model) => model.cursor === 1)
            yield* Fiber.interrupt(second)

            const remaining = yield* TestComponent.reach(pane, withClients(1))

            expect(remaining.cursor).toBe(0)
          }),
      )

      if (collectsHere) {
        it.live("starting on a port already in use reports Failed with Bun's reason", () =>
          Effect.gen(function* () {
            const occupied = yield* BunWebSocketServer.make(0)
            const port = occupied.address.port

            const server = yield* Effect.gen(function* () {
              const pane = yield* mountPane

              yield* TestComponent.press("server.toggle")

              const failed = yield* TestComponent.reach(pane, (model) => ServerView.guards.Failed(model.server))

              return failed.server
            }).pipe(Effect.scoped, Effect.provide(paneLayerOn(port)))

            expect(server).toEqual(
              ServerView.cases.Failed.make({
                port,
                reason: "The port is already in use. Free it before starting the listener again.",
              }),
            )
          }),
        )
      }

      it.live("after a failed start, toggling again once the port is free starts the server on that port", () =>
        Effect.gen(function* () {
          const port = yield* freePort
          const testScope = yield* Effect.scope
          const held = yield* Scope.fork(testScope)

          yield* BunWebSocketServer.make(port).pipe(Scope.provide(held))

          const servers = yield* Effect.gen(function* () {
            const pane = yield* mountPane

            yield* TestComponent.press("server.toggle")

            const failed = yield* TestComponent.reach(
              pane,
              (model) => ServerView.guards.Failed(model.server) && isIdle(model),
            )

            yield* Scope.close(held, Exit.void)
            yield* TestComponent.press("server.toggle")

            const listening = yield* TestComponent.reach(pane, isListening)

            return { failed: failed.server, listening: listening.server }
          }).pipe(Effect.scoped, Effect.provide(paneLayerOn(port)))

          expect(ServerView.guards.Failed(servers.failed)).toBe(true)

          if (ServerView.guards.Failed(servers.failed)) {
            expect(servers.failed.port).toBe(port)

            if (collectsHere) {
              expect(servers.failed.reason).toBe(
                "The port is already in use. Free it before starting the listener again.",
              )
            }
          }

          expect(servers.listening).toEqual(ServerView.cases.Listening.make({ port }))
        }),
      )

      it.live(
        "toggles sent back to back or 0-3 ms apart each flip the server once, in order, and the status agrees with the port",
        () =>
          Effect.gen(function* () {
            const port = yield* freePort

            const outcomes = yield* Effect.gen(function* () {
              const pane = yield* mountPane
              const statusChanges = yield* recordStatusChanges

              return yield* Stream.fromIterable(expectedBurstOutcomes(port)).pipe(
                Stream.mapEffect(playBurst(pane, port, statusChanges)),
                Stream.takeUntil((comparison) => !Equal.equals(comparison.expected, comparison.outcome)),
                Stream.map((comparison) => comparison.outcome),
                Stream.runCollect,
              )
            }).pipe(Effect.scoped, Effect.provide(paneLayerOn(port)))

            expect(outcomes).toEqual(expectedBurstOutcomes(port))
          }),
        15_000,
      )

      it.live("a toggle sent while a toggle is running is kept, and stops the server once it listens", () =>
        Effect.gen(function* () {
          const port = yield* freePort
          const { changes, portBound } = yield* toggleTwiceOverlapping(port, 3)

          expect(changes).toEqual([`starting on ${port}`, `listening on ${port}`, "stopped"])
          expect(portBound).toBe(false)
        }),
      )

      it.live("a toggle queued behind a start on a held port is kept, and retries the start once that one fails", () =>
        Effect.gen(function* () {
          const occupied = yield* BunWebSocketServer.make(0)
          const port = occupied.address.port
          const { changes } = yield* toggleTwiceOverlapping(port, 4)

          expect(changes).toEqual([
            `starting on ${port}`,
            `failed on ${port}`,
            `starting on ${port}`,
            `failed on ${port}`,
          ])
        }),
      )

      itWithHost.effect(
        "pure projection: the connection log lists server and client changes newest first, each at the time it arrived",
        () =>
          Effect.gen(function* () {
            const feed = yield* scriptedClients
            const pane = yield* mountPane.pipe(Effect.provide(feed.layer))
            const checkout = client(1, "checkout-api", 0)
            const catalog = client(2, "catalog-worker", 5)

            yield* feed.server(DevToolsDomain.ServerStatus.Listening({ port: 34_437 }), 1)
            yield* feed.clients({ clients: [checkout], active: Option.some(checkout.id) }, 3, pane)
            yield* TestClock.adjust("5 seconds")
            yield* feed.clients({ clients: [checkout, catalog], active: Option.some(checkout.id) }, 4, pane)
            yield* TestClock.adjust("5 seconds")
            yield* feed.clients({ clients: [catalog], active: Option.some(catalog.id) }, 6, pane)
            yield* TestClock.adjust("5 seconds")
            yield* feed.server(DevToolsDomain.ServerStatus.Stopped(), 7, pane)

            expect(Array.map(TestComponent.modelOf(pane).log, logLine)).toEqual([
              "15s server stopped",
              "10s catalog-worker made active",
              "10s checkout-api disconnected",
              "5s catalog-worker connected",
              "0s checkout-api made active",
              "0s checkout-api connected",
              "0s server listening on 34437",
            ])
          }),
      )

      itWithHost.effect("pure projection: the clock stops while the pane is hidden and goes on when it shows", () =>
        Effect.gen(function* () {
          const feed = yield* scriptedClients
          const pane = yield* mountPane.pipe(Effect.provide(feed.layer))
          const seconds = Effect.sync(() => DateTime.toEpochMillis(TestComponent.modelOf(pane).now) / 1000)

          pane.setProps({ focus: "main", active: false })
          yield* TestClock.adjust("5 seconds")
          yield* TestHost.settle

          const hidden = yield* seconds

          pane.setProps({ focus: "main", active: true })
          yield* TestClock.adjust("5 seconds")
          yield* TestHost.settle

          const shown = yield* seconds

          expect([hidden, shown]).toEqual([0, 10])
        }),
      )

      itWithHost.effect(
        "pure projection: j in the details scrolls them for the selected client, and a new selection starts at the top",
        () =>
          Effect.gen(function* () {
            const feed = yield* scriptedClients
            const pane = yield* mountPane.pipe(Effect.provide(feed.layer))
            const checkout = client(1, "checkout-api", 0)
            const catalog = client(2, "catalog-worker", 0)

            yield* feed.clients({ clients: [checkout, catalog], active: Option.some(checkout.id) }, 3, pane)
            yield* TestComponent.press("details.down", "details.down")

            const scrolled = yield* TestComponent.reach(pane, (model) => State.detailsOffset(model) === 2)

            yield* TestComponent.press("client.next")

            const moved = yield* TestComponent.reach(pane, (model) => model.cursor === 1)

            expect([
              scrolled.cursor,
              Function.pipe(State.clientDetails(scrolled), Array.drop(2), Array.map(detailText)),
              State.detailsOffset(moved),
              Array.map(State.clientDetails(moved), detailText)[0],
            ]).toEqual([
              0,
              [
                "URL unavailable until server status is known",
                "",
                "Metrics poll the active client.",
                "The Tracer shows spans from every client.",
                "",
                "Server",
                "Status initializing",
                "Clients 2 connected",
              ],
              0,
              "catalog-worker · #2",
            ])
          }),
      )

      itWithHost.effect(
        "pure projection: a client left and returned to shows its details from the top, as does one the cursor clamps back to",
        () =>
          Effect.gen(function* () {
            const feed = yield* scriptedClients
            const pane = yield* mountPane.pipe(Effect.provide(feed.layer))
            const checkout = client(1, "checkout-api", 0)
            const catalog = client(2, "catalog-worker", 0)

            yield* feed.clients({ clients: [checkout, catalog], active: Option.some(checkout.id) }, 3, pane)
            yield* TestComponent.press("details.down", "details.down")
            yield* TestComponent.reach(pane, (model) => State.detailsOffset(model) === 2)
            yield* TestComponent.press("client.next")
            yield* TestComponent.reach(pane, (model) => model.cursor === 1)
            yield* TestComponent.press("client.prev")

            const returned = yield* TestComponent.reach(pane, (model) => model.cursor === 0)

            yield* TestComponent.press("details.down", "details.down", "client.next")
            yield* TestComponent.reach(pane, (model) => model.cursor === 1)
            yield* feed.clients({ clients: [checkout], active: Option.some(checkout.id) }, 4, pane)

            const clamped = TestComponent.modelOf(pane)

            expect([headingShown(returned), clamped.cursor, headingShown(clamped)]).toEqual([
              "checkout-api · #1 · active",
              0,
              "checkout-api · #1 · active",
            ])
          }),
      )

      itWithHost.effect(
        "pure projection: with no client selected, j scrolls to the server's facts, and a failure's reason",
        () =>
          Effect.gen(function* () {
            const feed = yield* scriptedClients
            const pane = yield* mountPane.pipe(Effect.provide(feed.layer))

            yield* feed.server(DevToolsDomain.ServerStatus.Failed({ port: 34_437, cause: portInUse(34_437) }), 1, pane)
            yield* TestComponent.press(...Array.replicate("details.down" as const, 3))

            const scrolled = yield* TestComponent.reach(pane, (model) => State.detailsOffset(model) === 3)

            expect(Function.pipe(State.clientDetails(scrolled), Array.drop(3), Array.map(detailText))).toEqual([
              "Status failed to start on port 34437",
              "Reason Failed to start server. Is port 34437 in use?",
              "Clients 0 connected",
            ])
          }),
      )

      itWithHost.effect(
        "pure projection: the connection log keeps only its newest 50 entries through connect and disconnect churn",
        () =>
          Effect.gen(function* () {
            const feed = yield* scriptedClients
            const pane = yield* mountPane.pipe(Effect.provide(feed.layer))
            const checkout = client(1, "checkout-api", 0)

            yield* Effect.forEach(
              Array.range(0, 59),
              (second) =>
                feed
                  .clients({ clients: second % 2 === 0 ? [checkout] : [], active: Option.none() }, 0)
                  .pipe(
                    Effect.andThen(TestComponent.reach(pane, arrived(second))),
                    Effect.andThen(TestClock.adjust("1 second")),
                  ),
              { concurrency: 1, discard: true },
            )

            const lines = Array.map(TestComponent.modelOf(pane).log, logLine)

            expect([lines.length, ...Array.take(lines, 2), lines[49]]).toEqual([
              50,
              "59s checkout-api disconnected",
              "58s checkout-api connected",
              "10s checkout-api connected",
            ])
          }),
      )

      itWithHost.effect("pure projection: details scrolling stops at the last line", () =>
        Effect.gen(function* () {
          const feed = yield* scriptedClients
          const pane = yield* mountPane.pipe(Effect.provide(feed.layer))
          const checkout = client(1, "checkout-api", 0)

          yield* feed.clients({ clients: [checkout], active: Option.some(checkout.id) }, 2, pane)
          yield* TestComponent.press(...Array.replicate("details.down" as const, 20))

          const bottom = yield* TestComponent.reach(pane, (model) => State.detailsOffset(model) === 9)

          yield* TestComponent.press("details.up")

          const back = yield* TestComponent.reach(pane, (model) => State.detailsOffset(model) < 9)

          expect([State.detailsOffset(back), State.clientDetails(bottom).length]).toEqual([8, 10])
        }),
      )

      itWithHost.effect("a start pressed while a toggle runs is dropped, and one pressed after it runs", () =>
        Effect.gen(function* () {
          const feed = yield* scriptedClients
          const gate = yield* Deferred.make<void>()
          const asked = yield* Ref.make<ReadonlyArray<string>>([])
          const written = { result: DevToolsDomain.ServerStatus.Stopped(), revision: SessionRevision.make(1) }

          const writes = Layer.mock(SessionWrites)({
            toggleServer: () =>
              Ref.update(asked, Array.append("toggle")).pipe(Effect.andThen(Deferred.await(gate)), Effect.as(written)),
            startServer: () => Ref.update(asked, Array.append("start")).pipe(Effect.as(written)),
          })

          const pane = yield* mountPane.pipe(Effect.provide([feed.layer, writes]))

          yield* TestComponent.press("server.toggle", "server.start")
          yield* TestComponent.reach(pane, isToggling)
          yield* Deferred.succeed(gate, undefined)
          yield* TestComponent.reach(pane, isIdle)

          const whileToggling = yield* Ref.get(asked)

          yield* TestComponent.press("server.start")
          yield* TestComponent.reach(pane, isIdle)

          const afterwards = yield* Ref.get(asked)

          expect([whileToggling, afterwards]).toEqual([["toggle"], ["toggle", "start"]])
        }),
      )

      itWithHost.effect(
        "a pane that is not shown moves its cursor, and leaves the details and copy keys to others",
        () =>
          Effect.gen(function* () {
            const feed = yield* scriptedClients
            const services = yield* Layer.build(feed.layer)
            const { next } = Context.get(services, CommandRequests.CommandRequests)

            const pane = yield* TestHost.mount(ClientsPane, { focus: "main", active: false }).pipe(
              Effect.provideContext(services),
            )

            const view = {
              clients: [client(1, "checkout-api", 0), client(2, "catalog-worker", 0)],
              active: Option.none(),
            }

            yield* feed.clients(view, 2, pane)
            yield* TestComponent.press("details.down", "selection.copy", "client.next")

            const hidden = yield* TestComponent.reach(pane, (model) => model.cursor === 1)

            pane.setProps({ focus: "main", active: true })
            yield* TestComponent.press("details.down", "selection.copy")

            const shown = yield* TestComponent.reach(pane, (model) => State.detailsOffset(model) === 1)
            const firstRequest = yield* next

            expect([State.detailsOffset(hidden), State.detailsOffset(shown)]).toEqual([0, 1])
            expect(firstRequest).toEqual(
              CommandRequests.CommandRequest.cases.Copy.make({ selected: State.clientsSelected(shown) }),
            )
          }),
      )
    })

    const detailText = State.DetailLine.match({
      Heading: (line) => line.text,
      Note: (line) => line.text,
      Fact: (line) =>
        State.DetailValue.match(line.value, {
          Text: (value) => `${line.label} ${value.text}`,
          Since: () => line.label,
        }),
      Blank: () => "",
    })

    const headingShown = (model: ClientsModel) =>
      detailText(
        Array.drop(State.clientDetails(model), State.detailsOffset(model))[0] ?? State.DetailLine.cases.Blank.make({}),
      )

    const scriptedClients = Effect.gen(function* () {
      const statuses = yield* Queue.unbounded<DevToolsDomain.ServerStatus>()
      const views = yield* Queue.unbounded<DevToolsDomain.ClientsView>()

      const layer = Layer.mergeAll(
        Layer.mock(DevToolsClients)({
          observations: { status: Stream.never, clients: Stream.never },
          status: Stream.fromQueue(statuses),
          clients: Stream.fromQueue(views),
        }),
        Layer.mock(SessionWrites)({}),
        CommandRequests.commandRequestsLayer,
      )

      return {
        layer,
        server: (status: DevToolsDomain.ServerStatus, entries: number, pane?: MountedPane) =>
          Queue.offer(statuses, status).pipe(Effect.andThen(logLength(Option.fromNullishOr(pane), entries))),
        clients: (view: DevToolsDomain.ClientsView, entries: number, pane?: MountedPane) =>
          Queue.offer(views, view).pipe(Effect.andThen(logLength(Option.fromNullishOr(pane), entries))),
      }
    })
  })
}
