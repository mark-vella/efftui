import { expect } from "bun:test"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Scope from "effect/Scope"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import { ClientId } from "@efftui/devtools/domain.ts"
import { frameClient, MetricsFrame, SelectionGeneration } from "@efftui/metrics/frame.ts"
import { MetricsPoller } from "@efftui/metrics/poller.ts"
import { PollingStatus } from "@efftui/metrics/polling.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { SessionRevision } from "@efftui/session/writes.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { freePort } from "@efftui/testing/free-port.ts"
import { connectMetricsApp, counter } from "@efftui/testing/metrics-app.ts"
import {
  clientsWhere,
  connectFirst,
  gatedSelectionWith,
  SelectionGate,
  selectionGateLayer,
} from "@efftui/testing/selection-gate.ts"
import { apiClient, inSession, request, sessionCredentials } from "@efftui/testing/session-api.ts"

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer, selectionGateLayer))

it.live("aborting an admitted HTTP selection keeps the later reset on client 2 paused", () =>
  Effect.gen(function* () {
    const port = yield* freePort
    const gate = yield* SelectionGate

    yield* inSession(
      Effect.gen(function* () {
        const client = yield* apiClient
        const poller = yield* MetricsPoller

        yield* client.writes.startServer({ headers: {} })
        yield* connectFirst(port)
        yield* connectMetricsApp(port, [counter("second", 2)], { unanswered: [1] })
        yield* clientsWhere(2)

        const selecting = yield* client.writes
          .selectClient({
            headers: { "x-efftui-consumer": { kind: "agent", name: "selection" } },
            payload: { clientId: ClientId.make(2) },
          })
          .pipe(Effect.forkScoped)

        yield* Deferred.await(gate.entered)
        yield* Fiber.interrupt(selecting)

        const resetting = yield* client.writes
          .resetMetrics({ headers: {} })
          .pipe(Effect.forkScoped({ startImmediately: true }))

        const registry = yield* client.session.clients()

        expect(registry.active).toEqual(Option.some(ClientId.make(2)))

        yield* Deferred.succeed(gate.release, undefined)

        const reset = yield* Fiber.join(resetting)

        const current = yield* poller.current
        const state = yield* SessionWrites.use((writes) => writes.current)

        expect(reset.status).toEqual(PollingStatus.cases.Paused.make({ clientId: ClientId.make(2) }))
        expect([current.status, current.frame]).toEqual([
          PollingStatus.cases.Paused.make({ clientId: ClientId.make(2) }),
          MetricsFrame.cases.Empty.make({
            clientId: Option.some(ClientId.make(2)),
            selectionGeneration: SelectionGeneration.make(2),
          }),
        ])
        expect(state.revision).toBe(SessionRevision.make(3))
        expect(Option.map(state.last, ({ write }) => write)).toEqual(Option.some("ResetMetrics"))
      }),
      { services: gatedSelectionWith(gate), settings: { server: { port } } },
    )
  }),
)

it.live("a selected socket departing before follow answers typed 404 and keeps the applied revision", () =>
  Effect.gen(function* () {
    const port = yield* freePort
    const gate = yield* SelectionGate

    yield* inSession(
      Effect.gen(function* () {
        const client = yield* apiClient
        const poller = yield* MetricsPoller
        const credentials = yield* sessionCredentials

        yield* client.writes.startServer({ headers: {} })
        yield* connectFirst(port)

        const second = yield* Scope.make()

        yield* Effect.addFinalizer(() => Scope.close(second, Exit.void))
        yield* connectMetricsApp(port, [counter("second", 2)]).pipe(Scope.provide(second))
        yield* clientsWhere(2)

        const selecting = yield* request(
          "PUT",
          "/api/clients/active",
          {
            ...credentials,
            "x-efftui-consumer": "agent:selection",
          },
          '{"clientId":2}',
        ).pipe(Effect.forkScoped)

        yield* Deferred.await(gate.entered)
        yield* Scope.close(second, Exit.void)

        const registry = yield* clientsWhere(1)
        const response = yield* Fiber.join(selecting)
        const state = yield* SessionWrites.use((writes) => writes.current)

        expect([response.status, response.body]).toEqual([404, '{"_tag":"ClientNotConnected","clientId":2}'])
        expect(registry.active).toEqual(Option.none())
        expect(frameClient((yield* poller.current).frame)).toEqual(Option.some(ClientId.make(1)))
        expect([state.revision, Option.map(state.last, ({ consumer, write }) => ({ consumer, write }))]).toEqual([
          SessionRevision.make(2),
          Option.some({ consumer: { kind: "agent", name: "selection" }, write: "SelectClient" }),
        ])

        yield* Deferred.succeed(gate.release, undefined)
      }),
      { services: gatedSelectionWith(gate), settings: { server: { port } } },
    )
  }),
)
