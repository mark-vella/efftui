import { expect } from "bun:test"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"

import { MetricsPoller } from "@efftui/metrics/poller.ts"
import { appConfigTestLayer, selfWatchedAppLayerWith } from "@efftui/testing/app-layer.ts"
import * as AppSession from "@efftui/testing/app-session.ts"
import { it } from "@efftui/testing/effect-test.ts"
import { freePort } from "@efftui/testing/free-port.ts"
import type { TestRendererSetup } from "@opentui/core/testing"

import * as BunWebSocketServer from "./bun-websocket-server.ts"
import { DevToolsClients } from "./clients.ts"

const sessionBudget = Duration.toMillis(Duration.seconds(20))

type Services = {
  readonly clients: DevToolsClients["Service"]
  readonly poller: MetricsPoller["Service"]
}

const selfWatchedAppOn = (port: number) => selfWatchedAppLayerWith(appConfigTestLayer({ server: { port } }))

const startSelfWatchedApp = Effect.gen(function* () {
  const services = yield* Deferred.make<Services>()

  const sharingServices = Layer.effectDiscard(
    Effect.gen(function* () {
      const clients = yield* DevToolsClients
      const poller = yield* MetricsPoller

      yield* Deferred.succeed(services, { clients, poller })
    }),
  )

  const port = yield* freePort

  const setup = yield* Effect.promise(() =>
    AppSession.startSession(sharingServices.pipe(Layer.provideMerge(selfWatchedAppOn(port)))),
  )

  yield* Effect.promise(() => AppSession.frameShowing(setup, "● efftui  #1"))

  const shared = yield* Deferred.await(services)

  return { setup, services: shared }
})

const telemetryCountWithin = (services: Services, window: Duration.Duration) =>
  services.clients.reports.pipe(Stream.interruptWhen(Effect.sleep(window)), Stream.runCount)

const untilTelemetryPauses = (services: Services) =>
  telemetryCountWithin(services, Duration.millis(500)).pipe(
    Effect.repeat({ until: (received) => received === 0, times: 20 }),
  )

const showTracer = (setup: TestRendererSetup) => AppSession.press(setup, "]")

it.live(
  "starts its server at launch, lists itself as efftui, and shows its services' own spans in its Tracer",
  () =>
    Effect.gen(function* () {
      const { setup } = yield* startSelfWatchedApp

      yield* Effect.promise(() => showTracer(setup))
      yield* Effect.promise(() => AppSession.frameShowing(setup, "DevToolsClients.requestMetrics"))
    }),
  sessionBudget,
)

it.live(
  "receiving its own telemetry makes no new spans, so with metrics polling paused its telemetry stops",
  () =>
    Effect.gen(function* () {
      const { services } = yield* startSelfWatchedApp

      const maybeReport = yield* services.clients.reports.pipe(Stream.runHead)

      expect(Option.isSome(maybeReport)).toBe(true)

      yield* services.poller.reset
      yield* untilTelemetryPauses(services)

      const afterPausing = yield* telemetryCountWithin(services, Duration.seconds(2))

      expect(afterPausing).toBe(0)
    }),
  sessionBudget,
)

it.live(
  "on a port already in use, shows its server failed and still quits",
  () =>
    Effect.gen(function* () {
      const testScope = yield* Effect.scope
      const scope = yield* Scope.fork(testScope)
      const occupied = yield* BunWebSocketServer.make(0).pipe(Scope.provide(scope))
      const port = occupied.address.port
      const appClosed = yield* Deferred.make<void>()
      const closedAfterApp = Layer.effectDiscard(Effect.addFinalizer(() => Deferred.succeed(appClosed, undefined)))

      const setup = yield* Effect.promise(() =>
        AppSession.startSession(selfWatchedAppOn(port).pipe(Layer.provideMerge(closedAfterApp)), { scope }),
      )

      yield* Effect.promise(() => AppSession.frameShowing(setup, `server failed on :${port}`))
      yield* Effect.promise(() => AppSession.closeSession())

      const maybeClosed = yield* Deferred.await(appClosed).pipe(Effect.timeoutOption(Duration.seconds(5)))

      expect(Option.isSome(maybeClosed)).toBe(true)
    }),
  sessionBudget,
)
