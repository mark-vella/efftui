import * as Array from "effect/Array"
import * as Cause from "effect/Cause"
import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as DateTime from "effect/DateTime"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as FiberHandle from "effect/FiberHandle"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Predicate from "effect/Predicate"
import * as PubSub from "effect/PubSub"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import * as Semaphore from "effect/Semaphore"
import * as Stream from "effect/Stream"
import * as SynchronizedRef from "effect/SynchronizedRef"
import * as DevToolsSchema from "effect/devtools/DevToolsSchema"
import * as DevToolsServer from "effect/devtools/DevToolsServer"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as SocketServer from "effect/socket/SocketServer"

import { DefaultServerHost, DefaultServerPort } from "@efftui/config/defaults.ts"
import { consumerLabel, tuiConsumer } from "@efftui/session/consumer.ts"
import type { SessionRequestFailed } from "@efftui/session/error.ts"
import * as Projection from "@efftui/session/projection.ts"

import * as BunWebSocketServer from "./bun-websocket-server.ts"
import { ClientId, ClientName, ClientNameFromUrl, SampleId, ServerStatus, Telemetry } from "./domain.ts"
import type { ClientInfo, ClientsView, Departed, ObservedSnapshot, Reported } from "./domain.ts"
import { ClientNotConnected, ServerStartFailed } from "./error.ts"

const TelemetryCapacity = 4096

/** The VS Code extension's default DevTools port. */
export { DefaultServerHost, DefaultServerPort } from "@efftui/config/defaults.ts"

/** The port the app's DevTools server binds (default 34437). */
export const ServerPort = Context.Reference<number>("efftui/devtools/ServerPort", {
  defaultValue: () => DefaultServerPort,
})

/** The address the DevTools server listens on (default 127.0.0.1), read when `DevToolsClients` is built. */
export const ServerHost = Context.Reference<string>("efftui/devtools/ServerHost", {
  defaultValue: () => DefaultServerHost,
})

type Flight = Data.TaggedEnum<{
  Idle: {}
  Requested: { readonly reply: Deferred.Deferred<ObservedSnapshot, ClientNotConnected> }
  Closed: {}
}>

const Flight = Data.taggedEnum<Flight>()

type MetricsLine = {
  readonly request: Effect.Effect<ObservedSnapshot, ClientNotConnected>
  readonly observe: Effect.Effect<Stream.Stream<ObservedSnapshot>, never, Scope.Scope>
  readonly receive: (snapshot: DevToolsSchema.MetricsSnapshot) => Effect.Effect<void>
}

const makeMetricsLine = Effect.fnUntraced(function* (clientId: ClientId, send: DevToolsServer.Client["send"]) {
  const disconnected = ClientNotConnected.make({ clientId })
  const observed = yield* Effect.acquireRelease(PubSub.unbounded<ObservedSnapshot>(), PubSub.shutdown)
  const snapshotCount = yield* Ref.make(0)

  const flight = yield* Effect.acquireRelease(SynchronizedRef.make<Flight>(Flight.Idle()), (current) =>
    SynchronizedRef.getAndSet(current, Flight.Closed()).pipe(
      Effect.flatMap(
        Flight.$match({
          Idle: () => Effect.void,
          Requested: ({ reply }) => Deferred.fail(reply, disconnected),
          Closed: () => Effect.void,
        }),
      ),
    ),
  )

  const admit = Flight.$match({
    Idle: () =>
      Deferred.make<ObservedSnapshot, ClientNotConnected>().pipe(
        Effect.tap(() => send(DevToolsSchema.MetricsRequest.make({}))),
        Effect.map((reply) => [reply, Flight.Requested({ reply })] as const),
      ),
    Requested: (requested) => Effect.succeed([requested.reply, requested] as const),
    Closed: () => Effect.fail(disconnected),
  })

  const settle = (snapshot: ObservedSnapshot) =>
    Flight.$match({
      Idle: (idle): Effect.Effect<Flight> => Effect.succeed(idle),
      Requested: ({ reply }) => Deferred.succeed(reply, snapshot).pipe(Effect.as(Flight.Idle())),
      Closed: (closed) => Effect.succeed(closed),
    })

  const receive = Effect.fnUntraced(function* (snapshot: DevToolsSchema.MetricsSnapshot) {
    const polledAt = yield* DateTime.now
    const sampleId = SampleId.make(yield* Ref.updateAndGet(snapshotCount, (count) => count + 1))
    const observation = { clientId, sampleId, polledAt, snapshot }

    yield* SynchronizedRef.updateEffect(flight, (current) =>
      PubSub.publish(observed, observation).pipe(Effect.andThen(settle(observation)(current))),
    )
  })

  const request = SynchronizedRef.modifyEffect(flight, admit).pipe(
    Effect.uninterruptible,
    Effect.flatMap(Deferred.await),
  )

  const observe = PubSub.subscribe(observed).pipe(Effect.map(Stream.fromSubscription))

  return { request, observe, receive } satisfies MetricsLine
})

type Connection = {
  readonly info: ClientInfo
  readonly metrics: MetricsLine
}

type Registry = {
  readonly connections: ReadonlyArray<Connection>
  readonly active: Option.Option<ClientId>
}

const emptyRegistry: Registry = { connections: [], active: Option.none() }

const connect =
  (connection: Connection) =>
  (registry: Registry): Registry => ({
    connections: Array.append(registry.connections, connection),
    active: Option.orElseSome(registry.active, () => connection.info.id),
  })

const disconnect =
  (id: ClientId) =>
  (registry: Registry): Registry => ({
    connections: Array.filter(registry.connections, (connection) => connection.info.id !== id),
    active: Option.filter(registry.active, (active) => active !== id),
  })

const activate =
  (id: ClientId) =>
  (registry: Registry): Registry => ({ ...registry, active: Option.some(id) })

const requireConnection = (registry: Registry, id: ClientId) =>
  Array.findFirst(registry.connections, (connection) => connection.info.id === id).pipe(
    Effect.fromOption,
    Effect.mapError(() => ClientNotConnected.make({ clientId: id })),
  )

const toView = (registry: Registry): ClientsView => ({
  clients: Array.map(registry.connections, (connection) => connection.info),
  active: registry.active,
})

const logStatus = ServerStatus.$match({
  Stopped: () => Effect.logInfo("DevTools server stopped"),
  Starting: ({ port }) => Effect.logInfo("DevTools server starting").pipe(Effect.annotateLogs({ port })),
  Listening: ({ port }) => Effect.logInfo("DevTools server listening").pipe(Effect.annotateLogs({ port })),
  Failed: ({ port, cause }) => Effect.logError("DevTools server failed", cause).pipe(Effect.annotateLogs({ port })),
})

const isRunning = (status: ServerStatus) =>
  ServerStatus.$is("Starting")(status) || ServerStatus.$is("Listening")(status)

const requestedName = Effect.serviceOption(HttpServerRequest.HttpServerRequest).pipe(
  Effect.map((request) =>
    request.pipe(
      Option.flatMap(HttpServerRequest.toURL),
      Option.flatMap((url) => Option.fromNullishOr(url.searchParams.get("name"))),
      Option.flatMap(Schema.decodeOption(ClientNameFromUrl)),
    ),
  ),
)

/**
 * The DevTools server and the clients connected to it.
 *
 * - `select` makes a connected client the active one and returns the client that was active before.
 * - `requestMetrics` asks a client for a metrics snapshot. A client has at most one request outstanding: a call while
 *   one is outstanding waits for it instead of sending another. A caller that stops waiting leaves it outstanding until
 *   the client sends a snapshot, solicited or not, or disconnects; then every waiting caller receives that snapshot, or
 *   fails with `ClientNotConnected`.
 * - `observeMetrics` delivers, once each, every snapshot the client sends after it subscribes, for as long as its scope
 *   lasts. The stream ends when the client disconnects, dropping any snapshot the subscriber has not taken yet.
 */
export class DevToolsClients extends Context.Service<
  DevToolsClients,
  {
    readonly observations: {
      readonly status: Stream.Stream<Projection.Projection<ServerStatus>>
      readonly clients: Stream.Stream<Projection.Projection<ClientsView>>
    }
    readonly status: Stream.Stream<ServerStatus>
    readonly clients: Stream.Stream<ClientsView>
    readonly reports: Stream.Stream<Reported>
    readonly departures: Stream.Stream<Departed>
    readonly start: (port: number) => Effect.Effect<void, ServerStartFailed | SessionRequestFailed>
    readonly stop: Effect.Effect<void, SessionRequestFailed>
    readonly toggle: (port: number) => Effect.Effect<void, ServerStartFailed | SessionRequestFailed>
    readonly select: (id: ClientId) => Effect.Effect<Option.Option<ClientId>, ClientNotConnected | SessionRequestFailed>
    readonly requestMetrics: (id: ClientId) => Effect.Effect<ObservedSnapshot, ClientNotConnected>
    readonly observeMetrics: (
      id: ClientId,
    ) => Effect.Effect<Stream.Stream<ObservedSnapshot>, ClientNotConnected, Scope.Scope>
  }
>()("efftui/devtools/DevToolsClients") {
  static readonly layer = Layer.effect(
    DevToolsClients,
    Effect.gen(function* () {
      const status = yield* Projection.make<ServerStatus>(ServerStatus.Stopped())
      const registry = yield* Projection.make(emptyRegistry)
      const reports = yield* PubSub.sliding<Reported>(TelemetryCapacity)
      const departures = yield* PubSub.unbounded<Departed>()
      const nextClientId = yield* Ref.make(1)
      const server = yield* FiberHandle.make()
      const lifecycle = yield* Semaphore.make(1)
      const host = yield* ServerHost

      const setStatus = (next: ServerStatus) => Projection.set(status, next).pipe(Effect.andThen(logStatus(next)))

      const handleClient = Effect.fnUntraced(function* (client: DevToolsServer.Client) {
        const nextId = yield* Ref.getAndUpdate(nextClientId, (n) => n + 1)
        const requested = yield* requestedName
        const connectedAt = yield* DateTime.now

        const id = ClientId.make(nextId)
        const name = Option.getOrElse(requested, () => ClientName.make(`Client #${id}`))

        const metrics = yield* makeMetricsLine(id, client.send)

        const depart = Clock.currentTimeNanos.pipe(
          Effect.flatMap((at) => PubSub.publish(departures, Telemetry.Departed({ clientId: id, at }))),
          Effect.andThen(Projection.update(registry, disconnect(id))),
        )

        yield* Effect.acquireRelease(
          Projection.update(registry, connect({ info: { id, name, connectedAt }, metrics })),
          () => depart,
        )

        yield* Stream.fromQueue(client.queue).pipe(
          Stream.runForEach(
            Match.valueTags({
              Span: (span) => PubSub.publish(reports, Telemetry.Reported({ clientId: id, message: span })),
              SpanEvent: (event) => PubSub.publish(reports, Telemetry.Reported({ clientId: id, message: event })),
              MetricsSnapshot: metrics.receive,
            }),
          ),
        )
      }, Effect.scoped)

      const serve = Effect.fn("DevToolsClients.serve", { root: true })(
        function* (port: number, listening: Deferred.Deferred<void, SocketServer.SocketServerError>) {
          const socketServer = yield* BunWebSocketServer.make(port, host)

          yield* setStatus(ServerStatus.Listening({ port: socketServer.address.port }))
          yield* Deferred.succeed(listening, undefined)

          return yield* DevToolsServer.run(handleClient).pipe(
            Effect.provideService(SocketServer.SocketServer, socketServer),
          )
        },
        Effect.scoped,
        (effect, port, listening) =>
          Effect.catchCauseIf(effect, Predicate.not(Cause.hasInterruptsOnly), (cause) =>
            setStatus(ServerStatus.Failed({ port, cause })).pipe(Effect.andThen(Deferred.failCause(listening, cause))),
          ),
      )

      const startServer = Effect.fnUntraced(function* (port: number) {
        const listening = yield* Deferred.make<void, SocketServer.SocketServerError>()

        yield* setStatus(ServerStatus.Starting({ port }))
        yield* FiberHandle.run(server, serve(port, listening))

        return yield* Deferred.await(listening).pipe(
          Effect.mapError((cause) => ServerStartFailed.make({ port, cause })),
        )
      })

      const stopServer = FiberHandle.clear(server).pipe(Effect.andThen(setStatus(ServerStatus.Stopped())))

      const whenRunning = <E>(onRunning: Effect.Effect<void, E>, onStopped: Effect.Effect<void, E>) =>
        Projection.get(status).pipe(Effect.flatMap((current) => (isRunning(current) ? onRunning : onStopped)))

      const start = Effect.fn("DevToolsClients.start")(
        (port: number) => whenRunning(Effect.void, startServer(port)),
        Semaphore.withPermit(lifecycle),
      )

      const stop = stopServer.pipe(Semaphore.withPermit(lifecycle), Effect.withSpan("DevToolsClients.stop"))

      const toggle = Effect.fn("DevToolsClients.toggle")(
        (port: number) => whenRunning(stopServer, startServer(port)),
        Semaphore.withPermit(lifecycle),
      )

      const select = Effect.fn("DevToolsClients.select")(function* (id: ClientId) {
        return yield* Projection.modifyEffect(registry, (current) =>
          requireConnection(current, id).pipe(Effect.as([current.active, activate(id)(current)] as const)),
        )
      })

      const connectionOf = (id: ClientId) =>
        Projection.get(registry).pipe(Effect.flatMap((current) => requireConnection(current, id)))

      const requestMetrics = Effect.fn("DevToolsClients.requestMetrics")(function* (id: ClientId) {
        const connection = yield* connectionOf(id)

        return yield* connection.metrics.request
      })

      const observeMetrics = Effect.fn("DevToolsClients.observeMetrics")(function* (id: ClientId) {
        const connection = yield* connectionOf(id)

        return yield* connection.metrics.observe
      })

      return DevToolsClients.of({
        observations: {
          status: Projection.observations(status),
          clients: Projection.observations(registry).pipe(
            Stream.map(({ revision, value }) => ({ revision, value: toView(value) })),
          ),
        },
        status: Projection.changes(status),
        clients: Projection.changes(registry).pipe(Stream.map(toView)),
        reports: Stream.fromPubSub(reports),
        departures: Stream.fromPubSub(departures),
        start,
        stop,
        toggle,
        select,
        requestMetrics,
        observeMetrics,
      })
    }),
  )
}

/**
 * Starts the DevTools server on `ServerPort` once built, without waiting for it to listen. A failure leaves the status
 * `Failed`.
 */
export const serverStartedAtLaunch = Layer.effectDiscard(
  Effect.gen(function* () {
    const clients = yield* DevToolsClients
    const port = yield* ServerPort

    yield* clients
      .start(port)
      .pipe(Effect.annotateLogs({ "session.consumer": consumerLabel(tuiConsumer) }), Effect.ignore, Effect.forkScoped)
  }),
)
