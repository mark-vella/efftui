import { describe, expect } from "bun:test"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as TestClock from "effect/testing/TestClock"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import {
  DebugAuthority,
  DebuggerChange,
  DebuggerState,
  DetachReason,
  LeaseHeld,
  TuiReconnectGrace,
  TuiInitialBindingTimeout,
  RemoteLeaseAdmission,
  debugAuthorityLayer,
} from "@efftui/debugger/DebugAuthority.ts"
import { InspectorClient, inspectorClientLayer } from "@efftui/debugger/InspectorClient.ts"
import { LeaseToken } from "@efftui/debugger/domain.ts"
import { debuggeeTestTimeout, spawnInspectable } from "@efftui/debugger/fixtures/inspectable-process.ts"
import { instrumentationApi } from "@efftui/debugger/instrumentation.ts"
import { devToolsClientsLayer } from "@efftui/devtools/clients.ts"
import { MetricsPoller, metricsPollerLayer } from "@efftui/metrics/poller.ts"
import { PollingStatus } from "@efftui/metrics/polling.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import {
  apiClient,
  inSession,
  lastSeenSettles,
  openEvents,
  request,
  sessionCredentials,
} from "@efftui/testing/session-api.ts"
import { SpanStore, spanStoreLayer } from "@efftui/tracer/SpanStore.ts"

import { LeaseHeader } from "./DebuggerApi.ts"

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer))

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

const agent = { kind: "agent", name: "lease-reader" } as const

const routes = [
  { method: "GET", path: "/api/session", field: "debugger" },
  { method: "GET", path: "/api/metrics", field: "frame" },
  { method: "POST", path: "/api/metrics/reset", field: "revision" },
  { method: "GET", path: "/api/debugger", field: "controller" },
] as const

for (const { method, path, field } of routes) {
  for (const header of ["valid", "missing", "wrong"] as const) {
    it.effect(
      `${method} ${path} with a ${header} lease header ${header === "valid" ? "renews" : "does not renew"} the holder`,
      () =>
        inSession(
          Effect.gen(function* () {
            const authority = yield* DebugAuthority
            const credentials = yield* sessionCredentials

            yield* authority.setAgentControl({ enabled: true, by: tuiConsumer })

            const { lease } = yield* authority.acquire(agent)

            yield* TestClock.adjust("179 seconds")

            const headers =
              header === "missing"
                ? credentials
                : {
                    ...credentials,
                    [LeaseHeader]: header === "valid" ? lease : LeaseToken.make("wrong"),
                  }

            const response = yield* request(method, path, headers)
            const body = yield* decodeJson(response.body)

            expect(response.status).toBe(200)
            expect(body).toHaveProperty(field)

            yield* TestClock.adjust("2 seconds")

            expect(Option.map((yield* authority.status).controller, ({ consumer }) => consumer)).toEqual(
              header === "valid" ? Option.some(agent) : Option.none(),
            )
          }),
        ),
    )
  }
}

it.effect("an ended lease token remains readable and cannot renew the replacement holder", () =>
  inSession(
    Effect.gen(function* () {
      const authority = yield* DebugAuthority
      const credentials = yield* sessionCredentials

      yield* authority.setAgentControl({ enabled: true, by: tuiConsumer })

      const { lease: ended } = yield* authority.acquire(agent)

      yield* authority.release(Option.some(ended))
      yield* authority.acquire({ kind: "agent", name: "replacement" })
      yield* TestClock.adjust("179 seconds")

      const response = yield* request("GET", "/api/session", { ...credentials, [LeaseHeader]: ended })
      const body = yield* decodeJson(response.body)

      expect(response.status).toBe(200)
      expect(body).toHaveProperty("debugger.controller.consumer.name", "replacement")

      yield* TestClock.adjust("2 seconds")

      expect((yield* authority.status).controller).toEqual(Option.none())
    }),
  ),
)

it.effect("a valid lease survives an open response and expires only after a fresh full idle period", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()

    const heldPoller = Layer.effect(
      MetricsPoller,
      Effect.gen(function* () {
        const poller = yield* MetricsPoller

        return MetricsPoller.of({
          ...poller,
          current: Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.andThen(poller.current),
          ),
        })
      }),
    ).pipe(Layer.provide(metricsPollerLayer))

    const services = Layer.merge(spanStoreLayer, heldPoller).pipe(Layer.provideMerge(devToolsClientsLayer))

    yield* inSession(
      Effect.gen(function* () {
        const authority = yield* DebugAuthority
        const credentials = yield* sessionCredentials

        yield* authority.setAgentControl({ enabled: true, by: tuiConsumer })

        const { lease } = yield* authority.acquire(agent)

        yield* TestClock.adjust("179 seconds")

        const reading = yield* request("GET", "/api/metrics", { ...credentials, [LeaseHeader]: lease }).pipe(
          Effect.forkScoped,
        )

        yield* Deferred.await(entered)
        yield* TestClock.adjust("181 seconds")

        expect(Option.map((yield* authority.status).controller, ({ consumer }) => consumer)).toEqual(Option.some(agent))

        yield* Deferred.succeed(release, undefined)

        const response = yield* Fiber.join(reading)
        const body = yield* decodeJson(response.body)

        expect(response.status).toBe(200)
        expect(body).toHaveProperty("status", PollingStatus.cases.Idle.make({}))

        const completedAt = yield* authority.status

        expect(Option.map(completedAt.controller, ({ lastSeen }) => lastSeen.epochMilliseconds)).toEqual(
          Option.some(360_000),
        )

        yield* TestClock.adjust("179 seconds")

        expect(Option.map((yield* authority.status).controller, ({ consumer }) => consumer)).toEqual(Option.some(agent))

        yield* TestClock.adjust("1 second")

        expect((yield* authority.status).controller).toEqual(Option.none())
      }).pipe(Effect.ensuring(Deferred.succeed(release, undefined))),
      { services },
    )
  }),
)

const holder = DebugAuthority.use((authority) =>
  authority.status.pipe(Effect.map(({ controller }) => Option.map(controller, ({ consumer }) => consumer))),
)

describe("an event stream", () => {
  it.effect(
    "with the holder's lease keeps it past the idle bound, and its idle period starts when the reader leaves",
    () =>
      inSession(
        Effect.gen(function* () {
          const authority = yield* DebugAuthority
          const credentials = yield* sessionCredentials

          yield* authority.setAgentControl({ enabled: true, by: tuiConsumer })

          const { lease } = yield* authority.acquire(agent)
          const reading = yield* openEvents({ ...credentials, [LeaseHeader]: lease })

          yield* TestClock.adjust("400 seconds")

          const holderPastIdle = yield* holder
          expect(holderPastIdle).toEqual(Option.some(agent))

          yield* Fiber.interrupt(reading)
          yield* lastSeenSettles(400_000)
          yield* TestClock.adjust("179 seconds")

          const holderAfterClose = yield* holder
          expect(holderAfterClose).toEqual(Option.some(agent))

          yield* TestClock.adjust("1 second")

          const holderAtTheEnd = yield* holder
          expect(holderAtTheEnd).toEqual(Option.none())
        }),
      ),
  )

  it.effect("without a lease leaves the holder's idle clock running", () =>
    inSession(
      Effect.gen(function* () {
        const authority = yield* DebugAuthority
        const credentials = yield* sessionCredentials

        yield* authority.setAgentControl({ enabled: true, by: tuiConsumer })
        yield* authority.acquire(agent)
        yield* openEvents(credentials)
        yield* TestClock.adjust("179 seconds")

        const holderBefore = yield* holder
        expect(holderBefore).toEqual(Option.some(agent))

        yield* TestClock.adjust("1 second")

        const holderAfter = yield* holder
        expect(holderAfter).toEqual(Option.none())
      }),
    ),
  )

  it.effect("with the holder's lease starts the idle period when the stream fails", () => {
    const failingTrees = Layer.effect(
      SpanStore,
      SpanStore.use((store) =>
        Effect.succeed(
          SpanStore.of({
            ...store,
            changes: store.changes.pipe(
              Stream.mapEffect((tree, index) => (index === 0 ? Effect.succeed(tree) : Effect.die("broken"))),
            ),
          }),
        ),
      ),
    ).pipe(Layer.provideMerge(spanStoreLayer))

    const services = Layer.merge(failingTrees, metricsPollerLayer).pipe(Layer.provideMerge(devToolsClientsLayer))

    return inSession(
      Effect.gen(function* () {
        const authority = yield* DebugAuthority
        const spans = yield* SpanStore
        const credentials = yield* sessionCredentials

        yield* authority.setAgentControl({ enabled: true, by: tuiConsumer })

        const { lease } = yield* authority.acquire(agent)
        const reading = yield* openEvents({ ...credentials, [LeaseHeader]: lease })

        yield* TestClock.adjust("100 seconds")
        yield* spans.reset
        yield* Fiber.join(reading)
        yield* lastSeenSettles(100_000)
        yield* TestClock.adjust("179 seconds")

        const holderBefore = yield* holder
        expect(holderBefore).toEqual(Option.some(agent))

        yield* TestClock.adjust("1 second")

        const holderAfter = yield* holder
        expect(holderAfter).toEqual(Option.none())
      }),
      { services },
    )
  })
})

const disconnected = DetachReason.cases.HolderDisconnected.make({ grace: Duration.seconds(10) })

const latestChange = DebugAuthority.use((authority) =>
  authority.changes.pipe(
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.orDie,
    Effect.map(({ change }) => change),
  ),
)

const closeStream = Effect.fnUntraced(function* (reading: Fiber.Fiber<unknown, unknown>, at: number) {
  yield* Fiber.interrupt(reading)
  yield* lastSeenSettles(at)
})

describe("a TUI lease bound to its event stream", () => {
  it.effect("is kept while the stream is open, and ends with HolderDisconnected 10 s after it closes", () =>
    inSession(
      Effect.gen(function* () {
        const authority = yield* DebugAuthority
        const credentials = yield* sessionCredentials

        const { lease } = yield* authority.acquire(tuiConsumer)
        const reading = yield* openEvents({ ...credentials, [LeaseHeader]: lease })

        yield* TestClock.adjust("1 hour")

        const holderWhileOpen = yield* holder
        expect(holderWhileOpen).toEqual(Option.some(tuiConsumer))

        yield* closeStream(reading, 3_600_000)
        yield* TestClock.adjust("9999 millis")

        const holderInGrace = yield* holder
        expect(holderInGrace).toEqual(Option.some(tuiConsumer))

        yield* TestClock.adjust("1 milli")

        const holderAfterGrace = yield* holder
        const change = yield* latestChange
        expect(holderAfterGrace).toEqual(Option.none())
        expect(change).toEqual(DebuggerChange.cases.LeaseEnded.make({ holder: tuiConsumer, reason: disconnected }))
        expect((yield* authority.renew(Option.some(lease)).pipe(Effect.flip)).message).toBe(
          "no debugger lease is currently held: the lease ended because its holder's event stream stayed closed for 10s; acquire a lease before sending control commands",
        )
      }),
    ),
  )

  it.effect("is kept when the TUI reconnects 9 s after its stream closed", () =>
    inSession(
      Effect.gen(function* () {
        const authority = yield* DebugAuthority
        const credentials = yield* sessionCredentials
        const headers = { ...credentials, [LeaseHeader]: (yield* authority.acquire(tuiConsumer)).lease }

        const first = yield* openEvents(headers)

        yield* TestClock.adjust("1 minute")
        yield* closeStream(first, 60_000)
        yield* TestClock.adjust("9 seconds")

        const reconnected = yield* openEvents(headers)

        yield* TestClock.adjust("1 hour")

        const holderReconnected = yield* holder
        expect(holderReconnected).toEqual(Option.some(tuiConsumer))

        yield* closeStream(reconnected, 3_669_000)
        yield* TestClock.adjust("10 seconds")

        const holderAfterGrace = yield* holder
        expect(holderAfterGrace).toEqual(Option.none())
      }),
    ),
  )

  it.effect("is kept while a second bound stream stays open after the first closes", () =>
    inSession(
      Effect.gen(function* () {
        const authority = yield* DebugAuthority
        const credentials = yield* sessionCredentials
        const headers = { ...credentials, [LeaseHeader]: (yield* authority.acquire(tuiConsumer)).lease }

        const first = yield* openEvents(headers)

        yield* openEvents(headers)
        yield* TestClock.adjust("1 minute")
        yield* closeStream(first, 60_000)
        yield* TestClock.adjust("1 hour")

        const holderNow = yield* holder
        expect(holderNow).toEqual(Option.some(tuiConsumer))
      }),
    ),
  )

  it.effect("lets an agent acquire the debugger once the grace has passed, and not before", () =>
    inSession(
      Effect.gen(function* () {
        const authority = yield* DebugAuthority
        const credentials = yield* sessionCredentials

        yield* authority.setAgentControl({ enabled: true, by: tuiConsumer })

        const { lease } = yield* authority.acquire(tuiConsumer)

        const reading = yield* openEvents({ ...credentials, [LeaseHeader]: lease })

        yield* TestClock.adjust("1 minute")
        yield* closeStream(reading, 60_000)
        yield* TestClock.adjust("9 seconds")

        const refused = yield* authority.acquire(agent).pipe(Effect.flip)

        yield* TestClock.adjust("1 second")
        yield* authority.acquire(agent)

        const holderNow = yield* holder
        expect(refused).toBeInstanceOf(LeaseHeld)
        expect(holderNow).toEqual(Option.some(agent))
      }),
    ),
  )

  it.effect("is never ended when no event stream carried it, even after lease-bearing requests", () =>
    inSession(
      Effect.gen(function* () {
        const authority = yield* DebugAuthority
        const credentials = yield* sessionCredentials

        const { lease } = yield* authority.acquire(tuiConsumer)

        const unbound = yield* openEvents(credentials)

        yield* Fiber.interrupt(unbound)

        const response = yield* request("GET", "/api/session", { ...credentials, [LeaseHeader]: lease })

        yield* TestClock.adjust("1 hour")

        const holderNow = yield* holder
        expect(response.status).toBe(200)
        expect(holderNow).toEqual(Option.some(tuiConsumer))
      }),
    ),
  )
})

it.live(
  "a bound TUI holder whose stream stays closed detaches and disarms the pause-on-defects it armed",
  () =>
    Effect.gen(function* () {
      const debuggee = yield* spawnInspectable("node", "defect-program.ts")
      const inspector = yield* InspectorClient

      const armed = Effect.scoped(
        inspector
          .connect(debuggee.url)
          .pipe(
            Effect.flatMap((connection) =>
              connection.send(
                "Runtime.evaluate",
                { expression: `${instrumentationApi}.pauseOnDefects()`, returnByValue: true },
                Schema.Struct({ result: Schema.Struct({ value: Schema.Boolean }) }),
              ),
            ),
          ),
      ).pipe(Effect.map(({ result }) => result.value))

      const detached = yield* inSession(
        Effect.gen(function* () {
          const authority = yield* DebugAuthority
          const credentials = yield* sessionCredentials

          const { lease, attachmentGeneration } = yield* authority.attach({
            consumer: tuiConsumer,
            lease: Option.none(),
            url: debuggee.url,
          })

          const reading = yield* openEvents({ ...credentials, [LeaseHeader]: lease })

          yield* authority.setPauseOnDefects({ lease: Option.some(lease), attachmentGeneration, enabled: true })

          const armedWhileHeld = yield* armed

          yield* Fiber.interrupt(reading)

          const update = yield* authority.changes.pipe(
            Stream.filter(({ change }) => DebuggerChange.guards.Detached(change)),
            Stream.runHead,
            Effect.flatMap(Effect.fromOption),
            Effect.orDie,
          )

          return { armedWhileHeld, update, armedAfterDetach: yield* armed }
        }),
        {
          authority: debugAuthorityLayer.pipe(Layer.provide(Layer.succeed(TuiReconnectGrace, Duration.millis(200)))),
        },
      )

      expect(detached.armedWhileHeld).toBe(true)
      expect(detached.update.change).toEqual(
        DebuggerChange.cases.Detached.make({
          holder: tuiConsumer,
          reason: DetachReason.cases.HolderDisconnected.make({ grace: Duration.millis(200) }),
        }),
      )
      expect(detached.update.status.state).toEqual(DebuggerState.cases.Detached.make({}))
      expect(detached.armedAfterDetach).toBe(false)
    }).pipe(Effect.provide(inspectorClientLayer)),
  debuggeeTestTimeout,
)

for (const binds of [false, true]) {
  it.effect(
    `an HTTP-admitted TUI lease ${binds ? "bound within its deadline stays held" : "expires at its initial deadline"}`,
    () =>
      inSession(
        Effect.gen(function* () {
          const authority = yield* DebugAuthority
          const client = yield* apiClient
          const credentials = yield* sessionCredentials
          const { leaseToken } = yield* client.debugger.acquire({ payload: { consumer: tuiConsumer } })

          yield* TestClock.adjust("9 seconds")
          expect((yield* authority.status).controller).toMatchObject({ value: { consumer: tuiConsumer } })

          if (binds) {
            yield* openEvents({ ...credentials, [LeaseHeader]: leaseToken })
          }

          yield* TestClock.adjust("1 second")
          expect(Option.map((yield* authority.status).controller, ({ consumer }) => consumer)).toEqual(
            binds ? Option.some(tuiConsumer) : Option.none(),
          )

          if (binds) {
            yield* TestClock.adjust("1 hour")
            expect(Option.map((yield* authority.status).controller, ({ consumer }) => consumer)).toEqual(
              Option.some(tuiConsumer),
            )
          }
        }),
      ),
  )
}

it.live(
  "an HTTP-admitted TUI holder that never binds detaches and disarms the pause-on-defects it armed",
  () =>
    Effect.gen(function* () {
      const debuggee = yield* spawnInspectable("node", "defect-program.ts")
      const inspector = yield* InspectorClient

      const armed = Effect.scoped(
        inspector
          .connect(debuggee.url)
          .pipe(
            Effect.flatMap((connection) =>
              connection.send(
                "Runtime.evaluate",
                { expression: `${instrumentationApi}.pauseOnDefects()`, returnByValue: true },
                Schema.Struct({ result: Schema.Struct({ value: Schema.Boolean }) }),
              ),
            ),
          ),
      ).pipe(Effect.map(({ result }) => result.value))

      const detached = yield* inSession(
        Effect.gen(function* () {
          const authority = yield* DebugAuthority

          const { lease, attachmentGeneration } = yield* authority
            .attach({
              consumer: tuiConsumer,
              lease: Option.none(),
              url: debuggee.url,
            })
            .pipe(Effect.provideService(RemoteLeaseAdmission, true))

          yield* authority.setPauseOnDefects({ lease: Option.some(lease), attachmentGeneration, enabled: true })

          const armedWhileHeld = yield* armed

          const update = yield* authority.changes.pipe(
            Stream.filter(({ change }) => DebuggerChange.guards.Detached(change)),
            Stream.runHead,
            Effect.flatMap(Effect.fromOption),
            Effect.orDie,
          )

          return { armedWhileHeld, update, armedAfterDetach: yield* armed }
        }),
        {
          authority: debugAuthorityLayer.pipe(
            Layer.provide(Layer.succeed(TuiInitialBindingTimeout, Duration.seconds(1))),
          ),
        },
      )

      expect(detached.armedWhileHeld).toBe(true)
      expect(detached.update.change).toEqual(
        DebuggerChange.cases.Detached.make({
          holder: tuiConsumer,
          reason: DetachReason.cases.HolderDisconnected.make({ grace: Duration.seconds(1) }),
        }),
      )
      expect(detached.update.status.state).toEqual(DebuggerState.cases.Detached.make({}))
      expect(detached.armedAfterDetach).toBe(false)
    }).pipe(Effect.provide(inspectorClientLayer)),
  debuggeeTestTimeout,
)
