import { expect } from "bun:test"
import * as Array from "effect/Array"
import * as Clock from "effect/Clock"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Predicate from "effect/Predicate"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as String from "effect/String"
import * as DevTools from "effect/devtools/DevTools"
import type * as DevToolsSchema from "effect/devtools/DevToolsSchema"
import * as Socket from "effect/socket/Socket"

import { demo } from "@efftui/demo/program.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { freePort } from "@efftui/testing/free-port.ts"
import { connectMetricsApp, counter } from "@efftui/testing/metrics-app.ts"
import { sendRawSpans } from "@efftui/testing/raw-client.ts"
import { spanJson, startedAt } from "@efftui/tracer/fixtures.ts"

import { layerWebSocketConstructor } from "./bun-websocket-client.ts"
import * as BunWebSocketServer from "./bun-websocket-server.ts"
import { DevToolsClients, devToolsClientsLayer } from "./clients.ts"
import * as DevToolsDomain from "./domain.ts"
import { ClientNotConnected, ServerStartFailed } from "./error.ts"

const isClientNotConnected = Schema.is(ClientNotConnected)

const isServerStartFailed = Schema.is(ServerStartFailed)

const it = testEffect(devToolsClientsLayer.pipe(Layer.provideMerge(Logger.layer([Logger.tracerLogger]))))

function firstWhere<A, B extends A>(stream: Stream.Stream<A>, refinement: Predicate.Refinement<A, B>): Effect.Effect<B>
function firstWhere<A>(stream: Stream.Stream<A>, predicate: Predicate.Predicate<A>): Effect.Effect<A>
function firstWhere<A>(stream: Stream.Stream<A>, predicate: Predicate.Predicate<A>) {
  return stream.pipe(
    Stream.filter(predicate),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.timeout("5 seconds"),
    Effect.orDie,
  )
}

const current = <A>(stream: Stream.Stream<A>) => firstWhere(stream, Function.constTrue)

const startListening = Effect.gen(function* () {
  const clients = yield* DevToolsClients

  yield* clients.start(0)

  return yield* firstWhere(clients.status, DevToolsDomain.ServerStatus.$is("Listening")).pipe(
    Effect.map((listening) => listening.port),
  )
})

const failedPort = DevToolsDomain.ServerStatus.$match({
  Stopped: () => Option.none<number>(),
  Starting: () => Option.none<number>(),
  Listening: () => Option.none<number>(),
  Failed: (failed) => Option.some(failed.port),
})

const connectDemo = (port: number, name: string) =>
  demo.pipe(Effect.provide(DevTools.layer(`ws://localhost:${port}/?name=${name}`)), Effect.forkScoped)

const connectRaw = (port: number, query: string = "") =>
  Socket.makeWebSocket(`ws://localhost:${port}/${query}`).pipe(
    Effect.flatMap((socket) => socket.reader),
    Effect.provide(layerWebSocketConstructor),
  )

const clientsWhere = (predicate: Predicate.Predicate<DevToolsDomain.ClientsView>) =>
  DevToolsClients.use((clients) => firstWhere(clients.clients, predicate))

const withClientCount = (count: number) => (view: DevToolsDomain.ClientsView) => view.clients.length === count

const namesOf = (view: DevToolsDomain.ClientsView) => Array.map(view.clients, (client): string => client.name)

const spanPhase = (status: DevToolsSchema.SpanStatus) =>
  Match.valueTags(status, { Started: () => "started", Ended: () => "ended" })

const describeTelemetry = DevToolsDomain.Telemetry.$match({
  Reported: (reported) =>
    Match.valueTags(reported.message, {
      Span: (span) => `span ${span.name} ${spanPhase(span.status)}`,
      SpanEvent: (event) => `event ${event.name}`,
    }),
  Departed: (departed) => `client ${departed.clientId} departed`,
})

const isDescribedAs = (description: string) => (telemetry: DevToolsDomain.Telemetry) =>
  describeTelemetry(telemetry) === description

const oneRequest = DevToolsClients.use((clients) =>
  clients.reports.pipe(
    Stream.dropWhile(Predicate.not(isDescribedAs("span demo.request started"))),
    Stream.takeUntil(isDescribedAs("span demo.request ended")),
    Stream.runCollect,
    Effect.timeout("5 seconds"),
    Effect.orDie,
  ),
)

it.live("an app connecting with ?name=demo-app is listed under that name and becomes active", () =>
  Effect.gen(function* () {
    const port = yield* startListening

    yield* connectDemo(port, "demo-app")

    const view = yield* clientsWhere(withClientCount(1))

    expect(namesOf(view)).toEqual(["demo-app"])
    expect(Array.map(view.clients, (client) => client.id)).toEqual([DevToolsDomain.ClientId.make(1)])
    expect(view.active).toEqual(Option.some(DevToolsDomain.ClientId.make(1)))
  }),
)

it.live("reports carry the demo's spans and log events, tagged with the sending client", () =>
  Effect.gen(function* () {
    const port = yield* startListening
    const request = yield* Effect.forkScoped(oneRequest)

    yield* connectDemo(port, "demo-app")

    const received = yield* Fiber.join(request)

    expect(Array.map(received, describeTelemetry)).toEqual([
      "span demo.request started",
      "event request received",
      "span demo.validate started",
      "span demo.validate ended",
      "span demo.db.query started",
      "span demo.db.query ended",
      "span demo.db.query started",
      "span demo.db.query ended",
      "span demo.render started",
      "span demo.render ended",
      "event request handled",
      "span demo.request ended",
    ])
    expect(
      Function.pipe(
        received,
        Array.map((telemetry) => telemetry.clientId),
        Array.dedupe,
      ),
    ).toEqual([DevToolsDomain.ClientId.make(1)])
  }),
)

it.live("requestMetrics returns the demo's counter, gauge and histogram", () =>
  Effect.gen(function* () {
    const clients = yield* DevToolsClients
    const port = yield* startListening
    const request = yield* Effect.forkScoped(oneRequest)

    yield* connectDemo(port, "demo-app")
    yield* Fiber.join(request)

    const { snapshot } = yield* clients.requestMetrics(DevToolsDomain.ClientId.make(1))

    const demoMetrics = Function.pipe(
      snapshot.metrics,
      Array.filter((metric) => metric.id.startsWith("demo.")),
      Array.map((metric) => `${metric.id} ${metric.type}`),
    )

    expect(Array.sort(demoMetrics, Order.String)).toEqual([
      "demo.latency Histogram",
      "demo.queue_depth Gauge",
      "demo.requests Counter",
    ])
  }),
)

it.live(
  "overlapping metrics requests share one MetricsRequest, which a caller giving up leaves outstanding for the next snapshot",
  () =>
    Effect.gen(function* () {
      const clients = yield* DevToolsClients
      const port = yield* startListening
      const app = yield* connectMetricsApp(port, [counter("requests", 7)], { unanswered: [1] })

      yield* clientsWhere(withClientCount(1))

      const waiting = yield* Effect.forkScoped(clients.requestMetrics(DevToolsDomain.ClientId.make(1)))

      yield* app.requested(1)

      const maybeAnswer = yield* clients
        .requestMetrics(DevToolsDomain.ClientId.make(1))
        .pipe(Effect.timeoutOption("50 millis"))

      yield* app.report([counter("requests", 8)])
      yield* app.send

      const reply = yield* Fiber.join(waiting)

      yield* app.report([counter("requests", 99)])

      const next = yield* clients.requestMetrics(DevToolsDomain.ClientId.make(1))
      const requests = yield* app.requests

      expect(next.snapshot.metrics).toEqual([counter("requests", 99)])
      expect(requests).toBe(2)
      expect(Option.isNone(maybeAnswer)).toBe(true)
      expect(reply.clientId).toBe(DevToolsDomain.ClientId.make(1))
      expect(reply.sampleId).toBe(DevToolsDomain.SampleId.make(1))
      expect(reply.snapshot.metrics).toEqual([counter("requests", 8)])
      expect(next.sampleId).toBe(DevToolsDomain.SampleId.make(2))
    }),
)

it.live("a snapshot the client sends unasked answers the outstanding request, and is delivered once", () =>
  Effect.gen(function* () {
    const clients = yield* DevToolsClients
    const port = yield* startListening
    const app = yield* connectMetricsApp(port, [counter("requests", 7)], { unanswered: [1] })

    yield* clientsWhere(withClientCount(1))

    const observed = yield* clients.observeMetrics(DevToolsDomain.ClientId.make(1))
    const delivered = yield* observed.pipe(Stream.take(2), Stream.runCollect, Effect.forkScoped)
    const waiting = yield* Effect.forkScoped(clients.requestMetrics(DevToolsDomain.ClientId.make(1)))

    yield* app.requested(1)
    yield* app.send

    const reply = yield* Fiber.join(waiting)

    yield* app.report([counter("requests", 9)])
    yield* app.send

    const snapshots = yield* Fiber.join(delivered)

    expect(Array.map(snapshots, (snapshot) => snapshot.sampleId)).toEqual([
      DevToolsDomain.SampleId.make(1),
      DevToolsDomain.SampleId.make(2),
    ])
    expect(Array.map(snapshots, (snapshot) => snapshot.snapshot.metrics)).toEqual([
      [counter("requests", 7)],
      [counter("requests", 9)],
    ])
    expect(Array.head(snapshots)).toEqual(Option.some(reply))
  }),
)

it.live(
  "a client's metrics requests fail with ClientNotConnected once it disconnects, including one awaiting a reply",
  () =>
    Effect.gen(function* () {
      const clients = yield* DevToolsClients
      const port = yield* startListening
      const testScope = yield* Effect.scope
      const appScope = yield* Scope.fork(testScope)
      const app = yield* connectRaw(port).pipe(Scope.provide(appScope))

      yield* clientsWhere(withClientCount(1))

      const pending = yield* clients
        .requestMetrics(DevToolsDomain.ClientId.make(1))
        .pipe(Effect.flip, Effect.forkScoped)

      const received = yield* app.pull

      const joined = yield* clients
        .requestMetrics(DevToolsDomain.ClientId.make(1))
        .pipe(Effect.flip, Effect.forkScoped({ startImmediately: true }))

      yield* Scope.close(appScope, Exit.void)

      const errors = yield* Fiber.joinAll([pending, joined])
      const laterError = yield* Effect.flip(clients.requestMetrics(DevToolsDomain.ClientId.make(1)))

      expect(received).toEqual(['{"_tag":"MetricsRequest"}\n'])
      expect(errors).toEqual([
        ClientNotConnected.make({ clientId: DevToolsDomain.ClientId.make(1) }),
        ClientNotConnected.make({ clientId: DevToolsDomain.ClientId.make(1) }),
      ])
      expect(laterError).toBeInstanceOf(ClientNotConnected)
      expect(laterError.clientId).toBe(DevToolsDomain.ClientId.make(1))
    }),
)

it.live("a client that disconnects departs at the time it left the client list, after the last span it sent", () =>
  Effect.gen(function* () {
    const clients = yield* DevToolsClients
    const port = yield* startListening
    const testScope = yield* Effect.scope
    const appScope = yield* Scope.fork(testScope)

    const departed = yield* clients.departures.pipe(current, Effect.forkScoped)
    const spanArrived = yield* Effect.forkScoped(firstWhere(clients.reports, isDescribedAs("span job started")))

    yield* sendRawSpans(port, "job-app", [spanJson({ spanId: "job", name: "job", status: startedAt("1000") })]).pipe(
      Scope.provide(appScope),
    )
    yield* Fiber.join(spanArrived)

    const beforeClose = yield* Clock.currentTimeNanos

    yield* Scope.close(appScope, Exit.void)
    yield* clientsWhere(withClientCount(0))

    const afterLeaving = yield* Clock.currentTimeNanos
    const departure = yield* Fiber.join(departed)

    expect(describeTelemetry(departure)).toBe("client 1 departed")
    expect(departure.at >= beforeClose && departure.at <= afterLeaving).toBe(true)
  }),
)

it.live("disconnecting the active client removes it and clears the selection instead of moving it", () =>
  Effect.gen(function* () {
    const port = yield* startListening
    const first = yield* connectDemo(port, "first")

    yield* clientsWhere(withClientCount(1))
    yield* connectDemo(port, "second")
    yield* clientsWhere(withClientCount(2))
    yield* Fiber.interrupt(first)

    const view = yield* clientsWhere(withClientCount(1))

    expect(namesOf(view)).toEqual(["second"])
    expect(Array.map(view.clients, (client) => client.id)).toEqual([DevToolsDomain.ClientId.make(2)])
    expect(view.active).toEqual(Option.none())
  }),
)

it.live(
  "URL names lose control characters and are capped at 64 characters; a missing or unprintable name falls back to Client #<id>",
  () =>
    Effect.gen(function* () {
      const queries = ["", "?name=%1B%5B31mRED%1B%5B0m", "?name=%1B%07%20", `?name=${String.repeat("a", 70)}`]
      const port = yield* startListening

      yield* Effect.forEach(
        queries,
        (query, index) => connectRaw(port, query).pipe(Effect.andThen(clientsWhere(withClientCount(index + 1)))),
        { concurrency: 1, discard: true },
      )

      const view = yield* clientsWhere(withClientCount(queries.length))

      expect(namesOf(view)).toEqual(["Client #1", "[31mRED[0m", "Client #3", String.repeat("a", 64)])
    }),
)

it.live("select makes another connected client active and rejects unknown ids", () =>
  Effect.gen(function* () {
    const clients = yield* DevToolsClients
    const port = yield* startListening

    yield* connectDemo(port, "first")
    yield* clientsWhere(withClientCount(1))
    yield* connectDemo(port, "second")

    const before = yield* clientsWhere(withClientCount(2))

    yield* clients.select(DevToolsDomain.ClientId.make(2))

    const after = yield* current(clients.clients)
    const unknown = yield* Effect.flip(clients.select(DevToolsDomain.ClientId.make(99)))

    expect(namesOf(before)).toEqual(["first", "second"])
    expect(before.active).toEqual(Option.some(DevToolsDomain.ClientId.make(1)))
    expect(after.active).toEqual(Option.some(DevToolsDomain.ClientId.make(2)))
    expect(unknown).toBeInstanceOf(ClientNotConnected)

    if (isClientNotConnected(unknown)) {
      expect(unknown.clientId).toBe(DevToolsDomain.ClientId.make(99))
    }
  }),
)

it.live("start while listening keeps the running server", () =>
  Effect.gen(function* () {
    const clients = yield* DevToolsClients
    const port = yield* startListening

    yield* clients.start(0)

    const status = yield* current(clients.status)

    expect(status).toEqual(DevToolsDomain.ServerStatus.Listening({ port }))
  }),
)

it.live("stop disconnects every client, returns status to Stopped, and frees the port", () =>
  Effect.gen(function* () {
    const clients = yield* DevToolsClients
    const port = yield* freePort

    yield* clients.start(port)
    yield* connectDemo(port, "demo-app")
    yield* clientsWhere(withClientCount(1))
    yield* clients.stop

    const stopped = yield* current(clients.status)
    const view = yield* current(clients.clients)

    yield* clients.start(port)

    const restarted = yield* current(clients.status)

    expect(stopped).toEqual(DevToolsDomain.ServerStatus.Stopped())
    expect(view).toEqual({ clients: [], active: Option.none() })
    expect(restarted).toEqual(DevToolsDomain.ServerStatus.Listening({ port }))
  }),
)

it.live("toggles called together run one at a time, each flipping the status the previous one left", () =>
  Effect.gen(function* () {
    const clients = yield* DevToolsClients

    const port = yield* freePort

    const togglesTogether = (count: number) =>
      Effect.forEach(Array.range(1, count), () => clients.toggle(port), {
        concurrency: "unbounded",
        discard: true,
      }).pipe(Effect.andThen(current(clients.status)))

    const afterTwo = yield* togglesTogether(2)
    const afterThree = yield* togglesTogether(3)
    const afterFour = yield* togglesTogether(4)

    expect(afterTwo).toEqual(DevToolsDomain.ServerStatus.Stopped())
    expect(afterThree).toEqual(DevToolsDomain.ServerStatus.Listening({ port }))
    expect(afterFour).toEqual(DevToolsDomain.ServerStatus.Listening({ port }))
  }),
)

it.live("starting on a port already in use fails with that port and reports Failed", () =>
  Effect.gen(function* () {
    const clients = yield* DevToolsClients
    const occupied = yield* BunWebSocketServer.make(0)
    const port = occupied.address.port
    const error = yield* Effect.flip(clients.start(port))
    const status = yield* current(clients.status)

    expect(error).toBeInstanceOf(ServerStartFailed)

    if (isServerStartFailed(error)) {
      expect(error.port).toBe(port)
    }

    expect(failedPort(status)).toEqual(Option.some(port))
  }),
)
