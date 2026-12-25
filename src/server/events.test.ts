import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Cause from "effect/Cause"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Record from "effect/Record"
import * as Ref from "effect/Ref"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as Tracer from "effect/Tracer"
import * as TestClock from "effect/testing/TestClock"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import * as DebugAuthority from "@efftui/debugger/DebugAuthority.ts"
import { DevToolsClients, devToolsClientsLayer } from "@efftui/devtools/clients.ts"
import { ClientId, ServerStatus } from "@efftui/devtools/domain.ts"
import { MetricsFrame, SelectionGeneration } from "@efftui/metrics/frame.ts"
import * as MetricsPoller from "@efftui/metrics/poller.ts"
import { PollingStatus } from "@efftui/metrics/polling.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { connectMetricsApp, counter } from "@efftui/testing/metrics-app.ts"
import * as SessionApi from "@efftui/testing/session-api.ts"
import { SpanStore, spanStoreLayer } from "@efftui/tracer/SpanStore.ts"

import * as Api from "./Api.ts"
import { LeaseHeader } from "./DebuggerApi.ts"
import { SessionEndpoint } from "./SessionEndpoint.ts"
import * as SessionEvents from "./events.ts"

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer))

const agent = { kind: "agent", name: "events-reader" } as const

type Of<Type extends Api.SessionEvent["type"]> = Extract<Api.SessionEvent, { readonly type: Type }>

const reading = Effect.fnUntraced(function* <E>(events: Stream.Stream<Api.SessionEvent, E>) {
  const queue = yield* Queue.unbounded<Api.SessionEvent, E | Cause.Done>()

  yield* Stream.runIntoQueue(events, queue).pipe(Effect.forkScoped)

  const next = Queue.take(queue)

  const nextOf = Effect.fnUntraced(function* <Type extends Api.SessionEvent["type"]>(type: Type) {
    const isOf = (event: Api.SessionEvent): event is Of<Type> => event.type === type

    while (true) {
      const event = yield* next

      if (isOf(event)) {
        return event
      }
    }
  })

  return { next, nextOf }
})

const following = Effect.fnUntraced(function* (topics?: ReadonlyArray<Api.EventTopic>) {
  const client = yield* SessionApi.apiClient
  const events = yield* client.events.subscribe({ headers: {}, query: topics === undefined ? {} : { topics } })

  return yield* reading(events)
})

const startListening = DevToolsClients.use((clients) =>
  clients.start(0).pipe(
    Effect.andThen(
      clients.status.pipe(
        Stream.filter(ServerStatus.$is("Listening")),
        Stream.runHead,
        Effect.flatMap(Effect.fromOption),
      ),
    ),
    Effect.map((listening) => listening.port),
  ),
)

describe("GET /api/events", () => {
  it.effect("starts with a snapshot naming who last changed agent control", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        yield* DebugAuthority.DebugAuthority.use((authority) =>
          authority.setAgentControl({ enabled: true, by: tuiConsumer }),
        )

        const { nextOf } = yield* following()
        const snapshot = yield* nextOf("session.snapshot")

        expect([snapshot.debugger.agentControl, snapshot.debugger.agentControlSetBy]).toEqual([
          true,
          Option.some(tuiConsumer),
        ])
      }),
    ),
  )

  it.effect("starts with the session snapshot, stamped with the session's instance id and seq 0", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const endpoint = yield* SessionEndpoint
        const { next } = yield* following()

        const snapshot = yield* next

        expect(snapshot).toMatchObject({
          type: "session.snapshot",
          instanceId: endpoint.id,
          seq: 0,
          info: { id: endpoint.id, ingestStatus: Api.IngestStatus.cases.Stopped.make({}) },
          clients: { clients: [], active: Option.none() },
          polling: { status: PollingStatus.cases.Idle.make({}), intervalMillis: 500 },
          metrics: {
            frame: MetricsFrame.cases.Empty.make({
              clientId: Option.none(),
              selectionGeneration: SelectionGeneration.make(0),
            }),
          },
          debugger: {
            state: DebugAuthority.DebuggerState.cases.Detached.make({}),
            agentControl: false,
            agentControlSetBy: Option.none(),
          },
          spans: { treeRevision: 0, evicted: { roots: 0, children: 0, events: 0 } },
          writes: { revision: 0, last: Option.none() },
        })
      }),
    ),
  )

  it.effect("refuses a reader without the session password", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const response = yield* SessionApi.request("GET", "/api/events", {})

        expect(response.status).toBe(401)
        expect(response.body).toBe('{"_tag":"UnauthorizedError"}')
      }),
    ),
  )

  it.effect("refuses an explicitly empty topic query with a decoding failure", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const credentials = yield* SessionApi.sessionCredentials
        const response = yield* SessionApi.request("GET", "/api/events?topics=", credentials)

        expect(response.status).toBe(400)
        expect(response.body).toBe("")
      }),
    ),
  )

  it.effect("a slow initial source keeps snapshot first and retains changes before heartbeats begin", () =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()

      const gated = Layer.effect(
        MetricsPoller.MetricsPoller,
        MetricsPoller.MetricsPoller.use((poller) =>
          Effect.succeed(
            MetricsPoller.MetricsPoller.of({
              ...poller,
              observations: poller.observations.pipe(
                Stream.mapEffect((interval, index) =>
                  index === 0
                    ? Deferred.succeed(entered, undefined).pipe(
                        Effect.andThen(Deferred.await(release)),
                        Effect.as(interval),
                      )
                    : Effect.succeed(interval),
                ),
              ),
            }),
          ),
        ),
      ).pipe(Layer.provideMerge(MetricsPoller.metricsPollerLayer))

      const services = Layer.merge(spanStoreLayer, gated).pipe(Layer.provideMerge(devToolsClientsLayer))

      yield* SessionApi.inSession(
        Effect.gen(function* () {
          const reader = yield* following(["polling"]).pipe(Effect.forkScoped)
          const poller = yield* MetricsPoller.MetricsPoller

          yield* Deferred.await(entered)
          yield* poller.setPollInterval(Duration.millis(250))
          yield* TestClock.adjust("20 seconds")
          yield* Deferred.succeed(release, undefined)
          const { next } = yield* Fiber.join(reader)

          const first = yield* next
          const second = yield* next
          expect(first).toMatchObject({ type: "session.snapshot", seq: 0, polling: { intervalMillis: 500 } })
          expect(second).toMatchObject({ type: "polling.updated", seq: 1, polling: { intervalMillis: 250 } })

          yield* TestClock.adjust("10 seconds")
          const third = yield* next
          expect(third).toMatchObject({ type: "heartbeat", seq: 2 })
        }),
        { services },
      )
    }),
  )

  it.effect("sends a heartbeat every 10 seconds", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const { next } = yield* following()

        yield* next
        yield* TestClock.adjust("10 seconds")

        const firstBeat = yield* next
        expect(firstBeat).toMatchObject({ type: "heartbeat", seq: 1 })

        yield* TestClock.adjust("10 seconds")

        const secondBeat = yield* next
        expect(secondBeat).toMatchObject({ type: "heartbeat", seq: 2 })
      }),
    ),
  )

  it.effect("sends polling.updated for a shared polling write", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const writes = yield* SessionWrites
        const { next } = yield* following()

        yield* next
        yield* writes.setPolling(tuiConsumer, { interval: Option.some(Duration.millis(250)), paused: Option.none() })

        const updated = yield* next
        expect(updated).toMatchObject({
          type: "polling.updated",
          seq: 1,
          polling: { status: PollingStatus.cases.Idle.make({}), intervalMillis: 250 },
        })
      }),
    ),
  )

  it.effect("sends debugger.updated with the detach reason when an idle agent loses the lease", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        const { nextOf } = yield* following(["debugger"])

        yield* nextOf("session.snapshot")
        yield* authority.setAgentControl({ enabled: true, by: tuiConsumer })
        yield* authority.acquire(agent)

        const { change } = yield* nextOf("debugger.updated")
        expect(change).toEqual(
          DebugAuthority.DebuggerChange.cases.AgentControlSet.make({ by: tuiConsumer, enabled: true }),
        )
        const { change: currentChange } = yield* nextOf("debugger.updated")
        expect(currentChange).toEqual(DebugAuthority.DebuggerChange.cases.LeaseAcquired.make({ holder: agent }))

        yield* TestClock.adjust("180 seconds")

        const ended = yield* nextOf("debugger.updated")

        expect(ended.debugger.controller).toEqual(Option.none())
        expect(ended.change).toEqual(
          DebugAuthority.DebuggerChange.cases.LeaseEnded.make({
            holder: agent,
            reason: DebugAuthority.DetachReason.cases.HolderIdle.make({ idleTimeout: Duration.seconds(180) }),
          }),
        )
      }),
    ),
  )

  it.effect("sends debugger.updated with HolderDisconnected when a bound TUI stream stays closed for the grace", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const authority = yield* DebugAuthority.DebugAuthority
        const credentials = yield* SessionApi.sessionCredentials
        const { lease } = yield* authority.acquire(tuiConsumer)
        const { nextOf } = yield* following(["debugger"])

        yield* nextOf("session.snapshot")

        const bound = yield* SessionApi.openEvents({ ...credentials, [LeaseHeader]: lease })

        yield* TestClock.adjust("1 minute")
        yield* Fiber.interrupt(bound)
        yield* SessionApi.lastSeenSettles(60_000)
        yield* TestClock.adjust("10 seconds")

        const ended = yield* nextOf("debugger.updated")

        expect(ended.debugger.controller).toEqual(Option.none())
        expect(ended.change).toEqual(
          DebugAuthority.DebuggerChange.cases.LeaseEnded.make({
            holder: tuiConsumer,
            reason: DebugAuthority.DetachReason.cases.HolderDisconnected.make({ grace: Duration.seconds(10) }),
          }),
        )
      }),
    ),
  )

  it.effect("sends spans.changed with the new tree revision when the tree is cleared", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const spans = yield* SpanStore
        const { next } = yield* following()

        yield* next
        yield* spans.reset
        yield* TestClock.adjust("100 millis")

        const changed = yield* next
        const { id } = yield* SessionEndpoint
        expect(changed).toEqual({
          type: "spans.changed",
          instanceId: id,
          seq: 1,
          spans: { treeRevision: 1, evicted: { roots: 0, children: 0, events: 0 } },
        })
      }),
    ),
  )

  it.effect("sends ingest.status and clients.updated as the DevTools listener opens and a client connects", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const { nextOf } = yield* following(["ingest", "clients"])

        yield* nextOf("session.snapshot")

        const port = yield* startListening

        const { ingestStatus } = yield* nextOf("ingest.status")
        expect(ingestStatus).toEqual(Api.IngestStatus.cases.Starting.make({ port: 0 }))
        const { ingestStatus: currentIngestStatus } = yield* nextOf("ingest.status")
        expect(currentIngestStatus).toEqual(Api.IngestStatus.cases.Listening.make({ port }))

        yield* connectMetricsApp(port, [counter("requests", 1)], { name: "checkout" })

        const updated = yield* nextOf("clients.updated")

        expect(updated.clients).toMatchObject({ clients: [{ id: 1, name: "checkout" }], active: Option.some(1) })
      }),
    ),
  )
})

const promptPoller = Layer.mergeAll(
  spanStoreLayer,
  MetricsPoller.metricsPollerLayer.pipe(
    Layer.provide(Layer.succeed(MetricsPoller.MetricsRequestTimeout, Duration.millis(100))),
    Layer.provide(Layer.succeed(MetricsPoller.InitialPollInterval, Duration.hours(1))),
  ),
).pipe(Layer.provideMerge(devToolsClientsLayer))

describe("GET /api/events metrics", () => {
  it.live("sends metrics.frame for each snapshot the active client reports", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const { nextOf } = yield* following(["metrics"])

        yield* nextOf("session.snapshot")

        const port = yield* startListening

        yield* connectMetricsApp(port, [counter("requests", 7)])

        const { metrics } = yield* nextOf("metrics.frame").pipe(
          Effect.repeat({ until: (event) => MetricsFrame.guards.Observed(event.metrics.frame) }),
        )

        expect(metrics.status).toEqual(PollingStatus.cases.Polling.make({ clientId: ClientId.make(1) }))
        expect(metrics.frame).toMatchObject({
          clientId: 1,
          sampleId: 1,
          views: [{ key: '["Counter","requests",null,[]]' }],
        })
      }),
      { services: promptPoller },
    ),
  )

  it.live("sends metrics.stalled when the active client leaves a request unanswered", () =>
    SessionApi.inSession(
      Effect.gen(function* () {
        const { nextOf } = yield* following(["metrics"])

        yield* nextOf("session.snapshot")

        const port = yield* startListening

        yield* connectMetricsApp(port, [counter("requests", 7)], { unanswered: [1] })

        const stalled = yield* nextOf("metrics.stalled")
        expect(stalled).toMatchObject({ clientId: ClientId.make(1) })
      }),
      { services: promptPoller },
    ),
  )
})

describe("the session event feed", () => {
  it.live("loses no change made while the feed is still subscribing to its sources", () =>
    Effect.gen(function* () {
      const changed = yield* Ref.make(false)

      const changedOnSubscribe = Layer.effect(
        MetricsPoller.MetricsPoller,
        Effect.gen(function* () {
          const poller = yield* MetricsPoller.MetricsPoller

          const changeOnce = Ref.getAndSet(changed, true).pipe(
            Effect.flatMap((done) => (done ? Effect.void : poller.setPollInterval(Duration.millis(250)))),
            Effect.orDie,
          )

          return MetricsPoller.MetricsPoller.of({
            ...poller,
            observations: poller.observations.pipe(Stream.tap(() => changeOnce)),
          })
        }),
      ).pipe(Layer.provideMerge(MetricsPoller.metricsPollerLayer))

      const services = Layer.merge(spanStoreLayer, changedOnSubscribe).pipe(Layer.provideMerge(devToolsClientsLayer))

      yield* SessionApi.inSession(
        Effect.gen(function* () {
          const events = yield* SessionEvents.subscribe(Option.none())
          const { next } = yield* reading(events)

          const snapshot = yield* next

          const changedPolling = next.pipe(
            Effect.repeat({
              until: (event) => event.type === "polling.updated" && event.polling.intervalMillis === 250,
            }),
            Effect.timeoutOption("2 seconds"),
          )

          const maybeSnapshot = yield* snapshot.type === "session.snapshot" && snapshot.polling.intervalMillis === 250
            ? Effect.succeedSome(snapshot)
            : changedPolling

          expect(snapshot.type).toBe("session.snapshot")
          expect(Option.isSome(maybeSnapshot)).toBe(true)
        }),
        { services },
      )
    }),
  )

  it.live(
    "sends resync.required and ends a reader that fell 4096 events behind, and a new reader sees the current state",
    () =>
      SessionApi.inSession(
        Effect.gen(function* () {
          const writes = yield* SessionWrites
          const snapshotRead = yield* Deferred.make<void>()
          const resume = yield* Deferred.make<void>()
          const writeCount = 8192

          const events = yield* SessionEvents.subscribe(Option.none())

          const stalled = yield* events.pipe(
            Stream.tap((event) =>
              event.seq === 0
                ? Deferred.succeed(snapshotRead, undefined).pipe(Effect.andThen(Deferred.await(resume)))
                : Effect.void,
            ),
            Stream.runCollect,
            Effect.forkScoped,
          )

          yield* Deferred.await(snapshotRead)

          yield* Effect.forEach(
            Array.range(1, writeCount),
            (millis) =>
              writes.setPolling(tuiConsumer, { interval: Option.some(Duration.millis(millis)), paused: Option.none() }),
            { concurrency: 1, discard: true },
          )

          const fresh = yield* SessionEvents.subscribe(Option.none())
          const { next } = yield* reading(fresh)

          const snapshot = yield* next
          expect(snapshot).toMatchObject({
            type: "session.snapshot",
            seq: 0,
            polling: { intervalMillis: writeCount },
            writes: { revision: writeCount },
          })

          yield* Deferred.succeed(resume, undefined)

          const received = yield* Fiber.join(stalled)

          expect(Array.last(received)).toMatchObject(Option.some({ type: "resync.required", capacity: 4096 }))
          expect(received.length).toBeLessThan(writeCount)
        }),
      ),
    30_000,
  )
})

describe("the session API listener", () => {
  it.live(
    "keeps an event stream whose heartbeat is longer than Bun's default idle timeout open past 30 seconds",
    () =>
      SessionApi.inSession(
        Effect.gen(function* () {
          const { next } = yield* following()

          yield* next

          const firstBeat = yield* next
          const secondBeat = yield* next
          expect(firstBeat).toMatchObject({ type: "heartbeat", seq: 1 })
          expect(secondBeat).toMatchObject({ type: "heartbeat", seq: 2 })
        }),
      ).pipe(Effect.provideService(SessionEvents.HeartbeatInterval, Duration.seconds(16))),
    40_000,
  )
})

describe("closing the session", () => {
  it.live("ends its open event streams instead of waiting for their readers", () =>
    Effect.gen(function* () {
      const outlivesSession = yield* Effect.scope

      const { next } = yield* SessionApi.inSession(
        Effect.gen(function* () {
          const reader = yield* following().pipe(Effect.provideService(Scope.Scope, outlivesSession))

          yield* reader.next

          return reader
        }),
      )

      const ended = yield* Effect.flip(next)

      expect(Cause.isDone(ended)).toBe(true)
    }),
  )
})

describe("the count of event streams per consumer", () => {
  it.effect("traces opening a stream and asking for one under the consumer's label", () =>
    Effect.gen(function* () {
      const spans: Array<Tracer.NativeSpan> = []

      const tracer = Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options)

          spans.push(span)

          return span
        },
      })

      const consumers = yield* SessionEvents.EventStreamConsumers

      const streaming = yield* consumers
        .opened(tuiConsumer)
        .pipe(Effect.andThen(consumers.streaming(tuiConsumer)), Effect.scoped, Effect.withTracer(tracer))

      expect(streaming).toBe(true)
      expect(Array.map(spans, (recorded) => [recorded.name, Record.fromEntries(recorded.attributes)])).toEqual([
        ["EventStreamConsumers.opened", { "session.consumer": `tui:efftui@${process.pid}` }],
        ["EventStreamConsumers.streaming", { "session.consumer": `tui:efftui@${process.pid}` }],
      ])
    }).pipe(Effect.provide(SessionEvents.eventStreamConsumersLayer)),
  )
})
