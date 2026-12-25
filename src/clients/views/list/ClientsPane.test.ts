import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Cause from "effect/Cause"
import * as DateTime from "effect/DateTime"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as DevTools from "effect/devtools/DevTools"
import * as SocketServer from "effect/socket/SocketServer"
import * as TestClock from "effect/testing/TestClock"

import { ServerView } from "@efftui/clients/server-view.ts"
import { commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import { demo } from "@efftui/demo/program.ts"
import * as BunWebSocketServer from "@efftui/devtools/bun-websocket-server.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import { ClientId, ClientName, ServerStatus } from "@efftui/devtools/domain.ts"
import type { ClientInfo, ClientsView } from "@efftui/devtools/domain.ts"
import { RemoteSession, serverStatusOf } from "@efftui/remote/RemoteSession.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { SessionRevision } from "@efftui/session/writes.ts"
import { it, testEffect } from "@efftui/testing/effect-test.ts"
import { freePort } from "@efftui/testing/free-port.ts"
import { withLogLines } from "@efftui/testing/log-lines.ts"
import { appLayersOn } from "@efftui/testing/remote-session.ts"
import { createEffectActor, send, waitFor } from "@xstate/effect"
import type { EffectActor } from "@xstate/effect"

import { clientsMachine } from "./machine.ts"
import type { ClientsEvent } from "./machine.ts"
import { clientDetails, ConnectionEvent, DetailLine, DetailValue, detailsOffset } from "./state.ts"
import type { LogEntry } from "./state.ts"

type ClientsActor = EffectActor<typeof clientsMachine>

type ClientsSnapshot = ReturnType<ClientsActor["getSnapshot"]>

const reach = (actor: ClientsActor, predicate: (snapshot: ClientsSnapshot) => boolean) =>
  waitFor(actor, predicate, { timeout: "3 seconds" })

const listeningPort = (snapshot: ClientsSnapshot) =>
  ServerView.match(snapshot.context.server, {
    Initializing: () => Option.none<number>(),
    Stopped: () => Option.none<number>(),
    Starting: () => Option.none<number>(),
    Listening: ({ port }) => Option.some(port),
    Failed: () => Option.none<number>(),
  })

const isListening = (snapshot: ClientsSnapshot) => Option.isSome(listeningPort(snapshot))

const isIdle = (snapshot: ClientsSnapshot) => snapshot.matches("idle")

const isToggling = (snapshot: ClientsSnapshot) => snapshot.matches("togglingServer")

const withClients = (count: number) => (snapshot: ClientsSnapshot) => snapshot.context.clients.length === count

const namesOf = (snapshot: ClientsSnapshot) => Array.map(snapshot.context.clients, (client): string => client.name)

const startServer = Effect.fnUntraced(function* (actor: ClientsActor) {
  yield* send(actor, { type: "SERVER.TOGGLE" })

  const listening = yield* reach(actor, (snapshot) => isListening(snapshot) && isIdle(snapshot))

  return Option.getOrElse(listeningPort(listening), () => 0)
})

const connectDemo = (port: number, name: string) =>
  demo.pipe(Effect.provide(DevTools.layer(`ws://localhost:${port}/?name=${name}`)), Effect.forkScoped)

const sendAll = (actor: ClientsActor, events: ReadonlyArray<ClientsEvent>) =>
  Effect.forEach(events, (event) => send(actor, event), { concurrency: 1, discard: true })

const portIsBound = (port: number) =>
  BunWebSocketServer.make(port).pipe(
    Effect.scoped,
    Effect.as(false),
    Effect.orElseSucceed(() => true),
  )

const statusLabel = ServerStatus.$match({
  Stopped: () => "stopped",
  Starting: ({ port }) => `starting on ${port}`,
  Listening: ({ port }) => `listening on ${port}`,
  Failed: ({ port }) => `failed on ${port}`,
})

const recordStatusChanges = Effect.gen(function* () {
  const clients = yield* DevToolsClients
  const recorded = yield* Queue.unbounded<string>()
  const remote = yield* Effect.serviceOption(RemoteSession)

  const statuses = Option.match(remote, {
    onNone: () => clients.status,
    onSome: ({ client }) =>
      Stream.unwrap(client.events.subscribe({ headers: {}, query: {} })).pipe(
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
  (actor: ClientsActor, port: number, statusChanges: Effect.Success<typeof recordStatusChanges>) =>
  (expected: BurstOutcome, round: number) =>
    Effect.gen(function* () {
      yield* Effect.forEach(
        Array.range(1, expected.toggles),
        (toggle) => send(actor, { type: "SERVER.TOGGLE" }).pipe(Effect.andThen(pauseAfterToggle(round, toggle))),
        { concurrency: 1, discard: true },
      )

      const changes = yield* statusChanges(expected.statusChanges.length).pipe(
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
      )

      const settled = yield* waitFor(
        actor,
        (snapshot) => isIdle(snapshot) && Equal.equals(snapshot.context.server, expected.server),
        { timeout: "1 second" },
      ).pipe(Effect.orElseSucceed(() => actor.getSnapshot()))

      const outcome: BurstOutcome = {
        toggles: expected.toggles,
        statusChanges: changes,
        server: settled.context.server,
        portBound: yield* portIsBound(port),
      }

      return { expected, outcome }
    })

const arrived = (second: number) => (snapshot: ClientsSnapshot) =>
  Option.exists(Array.head(snapshot.context.log), (entry) => DateTime.toEpochMillis(entry.at) === second * 1000)

const client = (id: number, name: string, connectedAtSecond: number): ClientInfo => ({
  id: ClientId.make(id),
  name: ClientName.make(name),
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

const logLine = ({ at, event }: LogEntry) =>
  `${DateTime.toEpochMillis(at) / 1000}s ${ConnectionEvent.match(event, {
    ServerListening: ({ port }) => `server listening on ${port}`,
    ServerStopped: () => "server stopped",
    ServerFailed: ({ port }) => `server failed on ${port}`,
    ClientConnected: (connected) => `${connected.client.name} connected`,
    ClientDisconnected: (disconnected) => `${disconnected.client.name} disconnected`,
    ClientActivated: (activated) => `${activated.client.name} made active`,
  })}`

const logLength = (actor: Option.Option<ClientsActor>, entries: number) =>
  Option.match(actor, {
    onNone: () => Effect.void,
    onSome: (running) => reach(running, (snapshot) => snapshot.context.log.length === entries).pipe(Effect.asVoid),
  })

for (const { where, on: appLayerOn, collectsHere } of appLayersOn) {
  describe(where, () => {
    const itWithApp = testEffect(appLayerOn(0))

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
      ).pipe(Layer.provideMerge(appLayerOn(port)))

    const toggleTwiceOverlapping = Effect.fnUntraced(function* (port: number, statusChangeCount: number) {
      const gate = yield* Deferred.make<void>()

      return yield* Effect.gen(function* () {
        const actor = yield* createEffectActor(clientsMachine)
        const statusChanges = yield* recordStatusChanges

        yield* send(actor, { type: "SERVER.TOGGLE" })
        yield* reach(actor, isToggling)
        yield* send(actor, { type: "SERVER.TOGGLE" })
        yield* reach(actor, (snapshot) => snapshot.context.queuedToggles === 1)
        yield* Deferred.succeed(gate, undefined)

        const changes = yield* statusChanges(statusChangeCount)
        const portBound = yield* portIsBound(port)

        return { changes, portBound }
      }).pipe(Effect.scoped, Effect.provide(togglesHeldUntil(gate, port)))
    })

    describe("clients machine", () => {
      itWithApp.live("toggle starts the server on the injected port and toggle again stops it", () =>
        Effect.gen(function* () {
          const actor = yield* createEffectActor(clientsMachine)
          const initial = actor.getSnapshot().context.server
          const port = yield* startServer(actor)
          const listening = actor.getSnapshot().context.server

          yield* send(actor, { type: "SERVER.TOGGLE" })

          const stopped = yield* reach(actor, (snapshot) => ServerView.guards.Stopped(snapshot.context.server))

          expect(initial).toEqual(ServerView.cases.Initializing.make({}))
          expect(port).toBeGreaterThan(0)
          expect(listening).toEqual(ServerView.cases.Listening.make({ port }))
          expect(stopped.context.server).toEqual(ServerView.cases.Stopped.make({}))
        }),
      )

      itWithApp.live("a demo app appears under its URL name and becomes active, and disconnecting it clears both", () =>
        Effect.gen(function* () {
          const actor = yield* createEffectActor(clientsMachine)
          const port = yield* startServer(actor)
          const app = yield* connectDemo(port, "demo-app")
          const connected = yield* reach(actor, withClients(1))

          yield* Fiber.interrupt(app)

          const disconnected = yield* reach(actor, withClients(0))

          expect(namesOf(connected)).toEqual(["demo-app"])
          expect(connected.context.active).toEqual(Option.some(ClientId.make(1)))
          expect(disconnected.context.clients).toEqual([])
          expect(disconnected.context.active).toEqual(Option.none())
        }),
      )

      itWithApp.live("activate selects the client under the cursor", () =>
        Effect.gen(function* () {
          const actor = yield* createEffectActor(clientsMachine)
          const port = yield* startServer(actor)

          yield* connectDemo(port, "first")
          yield* reach(actor, withClients(1))
          yield* connectDemo(port, "second")

          const before = yield* reach(actor, withClients(2))

          yield* sendAll(actor, [{ type: "CURSOR.NEXT" }, { type: "CLIENT.ACTIVATE" }])

          const after = yield* reach(actor, (snapshot) => Option.contains(snapshot.context.active, ClientId.make(2)))

          expect(namesOf(before)).toEqual(["first", "second"])
          expect(before.context.active).toEqual(Option.some(ClientId.make(1)))
          expect(after.context.cursor).toBe(1)
          expect(after.context.active).toEqual(Option.some(ClientId.make(2)))
        }),
      )

      if (collectsHere) {
        itWithApp.live("starting the server and activating a client are shared writes the TUI makes and logs", () =>
          Effect.gen(function* () {
            const { result, lines } = yield* withLogLines(
              Effect.gen(function* () {
                const actor = yield* createEffectActor(clientsMachine)
                const port = yield* startServer(actor)

                yield* connectDemo(port, "first")
                yield* reach(actor, withClients(1))
                yield* connectDemo(port, "second")
                yield* reach(actor, withClients(2))
                yield* sendAll(actor, [{ type: "CURSOR.NEXT" }, { type: "CLIENT.ACTIVATE" }])
                yield* reach(
                  actor,
                  (snapshot) => Option.contains(snapshot.context.active, ClientId.make(2)) && isIdle(snapshot),
                )

                const writes = yield* SessionWrites.use((sessionWrites) => sessionWrites.current)

                return { port, writes }
              }).pipe(Effect.scoped),
            )

            expect([
              result.writes.revision,
              Option.map(result.writes.last, ({ consumer, write }) => ({ consumer, write })),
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
          const actor = yield* createEffectActor(clientsMachine)
          const port = yield* startServer(actor)

          yield* connectDemo(port, "first")
          yield* reach(actor, withClients(1))
          yield* connectDemo(port, "second")
          yield* reach(actor, withClients(2))

          yield* sendAll(actor, [{ type: "CURSOR.NEXT" }, { type: "CURSOR.NEXT" }, { type: "CLIENT.ACTIVATE" }])

          const pastLast = yield* reach(actor, (snapshot) => Option.contains(snapshot.context.active, ClientId.make(2)))

          yield* sendAll(actor, [{ type: "CURSOR.PREV" }, { type: "CURSOR.PREV" }, { type: "CLIENT.ACTIVATE" }])

          const pastFirst = yield* reach(actor, (snapshot) =>
            Option.contains(snapshot.context.active, ClientId.make(1)),
          )

          expect({ pastLast: pastLast.context.cursor, pastFirst: pastFirst.context.cursor }).toEqual({
            pastLast: 1,
            pastFirst: 0,
          })
        }),
      )

      itWithApp.live(
        "when the client under the cursor leaves, the cursor steps back onto the last remaining client",
        () =>
          Effect.gen(function* () {
            const actor = yield* createEffectActor(clientsMachine)
            const port = yield* startServer(actor)

            yield* connectDemo(port, "first")
            yield* reach(actor, withClients(1))

            const second = yield* connectDemo(port, "second")

            yield* reach(actor, withClients(2))
            yield* send(actor, { type: "CURSOR.NEXT" })
            yield* reach(actor, (snapshot) => snapshot.context.cursor === 1)
            yield* Fiber.interrupt(second)

            const remaining = yield* reach(actor, withClients(1))

            expect(remaining.context.cursor).toBe(0)
          }),
      )

      if (collectsHere) {
        it.live("starting on a port already in use reports Failed with Bun's reason", () =>
          Effect.gen(function* () {
            const occupied = yield* BunWebSocketServer.make(0)
            const port = occupied.address.port

            const server = yield* Effect.gen(function* () {
              const actor = yield* createEffectActor(clientsMachine)

              yield* send(actor, { type: "SERVER.TOGGLE" })

              const failed = yield* reach(actor, (snapshot) => ServerView.guards.Failed(snapshot.context.server))

              return failed.context.server
            }).pipe(Effect.scoped, Effect.provide(appLayerOn(port)))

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
            const actor = yield* createEffectActor(clientsMachine)

            yield* send(actor, { type: "SERVER.TOGGLE" })

            const failed = yield* reach(
              actor,
              (snapshot) => ServerView.guards.Failed(snapshot.context.server) && isIdle(snapshot),
            )

            yield* Scope.close(held, Exit.void)
            yield* send(actor, { type: "SERVER.TOGGLE" })

            const listening = yield* reach(actor, isListening)

            return { failed: failed.context.server, listening: listening.context.server }
          }).pipe(Effect.scoped, Effect.provide(appLayerOn(port)))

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
              const actor = yield* createEffectActor(clientsMachine)
              const statusChanges = yield* recordStatusChanges

              return yield* Stream.fromIterable(expectedBurstOutcomes(port)).pipe(
                Stream.mapEffect(playBurst(actor, port, statusChanges)),
                Stream.takeUntil(({ expected, outcome }) => !Equal.equals(expected, outcome)),
                Stream.map(({ outcome }) => outcome),
                Stream.runCollect,
              )
            }).pipe(Effect.scoped, Effect.provide(appLayerOn(port)))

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

      it.effect(
        "pure projection: the connection log lists server and client changes newest first, each at the time it arrived",
        () =>
          Effect.gen(function* () {
            const feed = yield* scriptedClients
            const actor = yield* createEffectActor(clientsMachine).pipe(Effect.provide(feed.layer))
            const checkout = client(1, "checkout-api", 0)
            const catalog = client(2, "catalog-worker", 5)

            yield* feed.server(ServerStatus.Listening({ port: 34_437 }), 1)
            yield* feed.clients({ clients: [checkout], active: Option.some(checkout.id) }, 3, actor)
            yield* TestClock.adjust("5 seconds")
            yield* feed.clients({ clients: [checkout, catalog], active: Option.some(checkout.id) }, 4, actor)
            yield* TestClock.adjust("5 seconds")
            yield* feed.clients({ clients: [catalog], active: Option.some(catalog.id) }, 6, actor)
            yield* TestClock.adjust("5 seconds")
            yield* feed.server(ServerStatus.Stopped(), 7, actor)

            expect(Array.map(actor.getSnapshot().context.log, logLine)).toEqual([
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

      it.effect(
        "pure projection: j in the details scrolls them for the selected client, and a new selection starts at the top",
        () =>
          Effect.gen(function* () {
            const feed = yield* scriptedClients
            const actor = yield* createEffectActor(clientsMachine).pipe(Effect.provide(feed.layer))
            const checkout = client(1, "checkout-api", 0)
            const catalog = client(2, "catalog-worker", 0)

            yield* feed.clients({ clients: [checkout, catalog], active: Option.some(checkout.id) }, 3, actor)
            yield* sendAll(actor, [{ type: "DETAILS.SCROLL_DOWN" }, { type: "DETAILS.SCROLL_DOWN" }])

            const scrolled = yield* reach(actor, (snapshot) => detailsOffset(snapshot.context) === 2)

            yield* send(actor, { type: "CURSOR.NEXT" })

            const moved = yield* reach(actor, (snapshot) => snapshot.context.cursor === 1)

            expect([
              scrolled.context.cursor,
              Array.map(Array.drop(clientDetails(scrolled.context), 2), detailText),
              detailsOffset(moved.context),
              Array.map(clientDetails(moved.context), detailText)[0],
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

      it.effect(
        "pure projection: a client left and returned to shows its details from the top, as does one the cursor clamps back to",
        () =>
          Effect.gen(function* () {
            const feed = yield* scriptedClients
            const actor = yield* createEffectActor(clientsMachine).pipe(Effect.provide(feed.layer))
            const checkout = client(1, "checkout-api", 0)
            const catalog = client(2, "catalog-worker", 0)

            yield* feed.clients({ clients: [checkout, catalog], active: Option.some(checkout.id) }, 3, actor)
            yield* sendAll(actor, [{ type: "DETAILS.SCROLL_DOWN" }, { type: "DETAILS.SCROLL_DOWN" }])
            yield* reach(actor, (snapshot) => detailsOffset(snapshot.context) === 2)
            yield* send(actor, { type: "CURSOR.NEXT" })
            yield* reach(actor, (snapshot) => snapshot.context.cursor === 1)
            yield* send(actor, { type: "CURSOR.PREV" })

            const returned = yield* reach(actor, (snapshot) => snapshot.context.cursor === 0)

            yield* sendAll(actor, [
              { type: "DETAILS.SCROLL_DOWN" },
              { type: "DETAILS.SCROLL_DOWN" },
              { type: "CURSOR.NEXT" },
            ])
            yield* reach(actor, (snapshot) => snapshot.context.cursor === 1)
            yield* feed.clients({ clients: [checkout], active: Option.some(checkout.id) }, 4, actor)

            const clamped = actor.getSnapshot()

            expect([headingShown(returned), clamped.context.cursor, headingShown(clamped)]).toEqual([
              "checkout-api · #1 · active",
              0,
              "checkout-api · #1 · active",
            ])
          }),
      )

      it.effect(
        "pure projection: with no client selected, j scrolls to the server's facts, and a failure's reason",
        () =>
          Effect.gen(function* () {
            const feed = yield* scriptedClients
            const actor = yield* createEffectActor(clientsMachine).pipe(Effect.provide(feed.layer))

            yield* feed.server(ServerStatus.Failed({ port: 34_437, cause: portInUse(34_437) }), 1, actor)
            yield* sendAll(actor, Array.replicate({ type: "DETAILS.SCROLL_DOWN" } as const, 3))

            const scrolled = yield* reach(actor, (snapshot) => detailsOffset(snapshot.context) === 3)

            expect(Array.map(Array.drop(clientDetails(scrolled.context), 3), detailText)).toEqual([
              "Status failed to start on port 34437",
              "Reason Failed to start server. Is port 34437 in use?",
              "Clients 0 connected",
            ])
          }),
      )

      it.effect(
        "pure projection: the connection log keeps only its newest 50 entries through connect and disconnect churn",
        () =>
          Effect.gen(function* () {
            const feed = yield* scriptedClients
            const actor = yield* createEffectActor(clientsMachine).pipe(Effect.provide(feed.layer))
            const checkout = client(1, "checkout-api", 0)

            yield* Effect.forEach(
              Array.range(0, 59),
              (second) =>
                feed
                  .clients({ clients: second % 2 === 0 ? [checkout] : [], active: Option.none() }, 0)
                  .pipe(Effect.andThen(reach(actor, arrived(second))), Effect.andThen(TestClock.adjust("1 second"))),
              { concurrency: 1, discard: true },
            )

            const log = actor.getSnapshot().context.log

            expect([log.length, ...Array.map(Array.take(log, 2), logLine), logLine(log[49]!)]).toEqual([
              50,
              "59s checkout-api disconnected",
              "58s checkout-api connected",
              "10s checkout-api connected",
            ])
          }),
      )

      it.effect("pure projection: details scrolling stops at the last line", () =>
        Effect.gen(function* () {
          const feed = yield* scriptedClients
          const actor = yield* createEffectActor(clientsMachine).pipe(Effect.provide(feed.layer))
          const checkout = client(1, "checkout-api", 0)

          yield* feed.clients({ clients: [checkout], active: Option.some(checkout.id) }, 2, actor)
          yield* sendAll(actor, Array.replicate({ type: "DETAILS.SCROLL_DOWN" } as const, 20))

          const bottom = yield* reach(actor, (snapshot) => detailsOffset(snapshot.context) === 9)

          yield* send(actor, { type: "DETAILS.SCROLL_UP" })

          const back = yield* reach(actor, (snapshot) => detailsOffset(snapshot.context) < 9)

          expect([detailsOffset(back.context), clientDetails(bottom.context).length]).toEqual([8, 10])
        }),
      )
    })

    const detailText = DetailLine.match({
      Heading: ({ text }) => text,
      Note: ({ text }) => text,
      Fact: ({ label, value }) =>
        DetailValue.match(value, {
          Text: ({ text }) => `${label} ${text}`,
          Since: () => label,
        }),
      Blank: () => "",
    })

    const headingShown = (snapshot: ClientsSnapshot) =>
      detailText(
        Array.drop(clientDetails(snapshot.context), detailsOffset(snapshot.context))[0] ??
          DetailLine.cases.Blank.make({}),
      )

    const scriptedClients = Effect.gen(function* () {
      const statuses = yield* Queue.unbounded<ServerStatus>()
      const views = yield* Queue.unbounded<ClientsView>()

      const layer = Layer.mergeAll(
        Layer.mock(DevToolsClients)({
          observations: { status: Stream.never, clients: Stream.never },
          status: Stream.fromQueue(statuses),
          clients: Stream.fromQueue(views),
        }),
        Layer.mock(SessionWrites)({}),
        commandRequestsLayer,
      )

      return {
        layer,
        server: (status: ServerStatus, entries: number, actor?: ClientsActor) =>
          Queue.offer(statuses, status).pipe(Effect.andThen(logLength(Option.fromNullishOr(actor), entries))),
        clients: (view: ClientsView, entries: number, actor?: ClientsActor) =>
          Queue.offer(views, view).pipe(Effect.andThen(logLength(Option.fromNullishOr(actor), entries))),
      }
    })
  })
}
