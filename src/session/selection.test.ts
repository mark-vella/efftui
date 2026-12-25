import { expect } from "bun:test"
import * as Array from "effect/Array"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"

import { BunServices } from "@effect/platform-bun"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import { ClientId, ServerStatus } from "@efftui/devtools/domain.ts"
import { ClientNotConnected } from "@efftui/devtools/error.ts"
import * as MetricsFrame from "@efftui/metrics/frame.ts"
import { MetricsPoller } from "@efftui/metrics/poller.ts"
import { PollingStatus } from "@efftui/metrics/polling.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { withLogLines } from "@efftui/testing/log-lines.ts"
import { connectMetricsApp, counter } from "@efftui/testing/metrics-app.ts"
import * as SelectionGate from "@efftui/testing/selection-gate.ts"

import { sessionExportLayer } from "./SessionExport.ts"
import { SessionWrites, sessionWritesLayer } from "./SessionWrites.ts"
import { SessionRevision } from "./writes.ts"

const it = testEffect(
  sessionWritesLayer.pipe(
    Layer.provideMerge(sessionExportLayer),
    Layer.provideMerge(SelectionGate.gatedSelection),
    Layer.provideMerge(BunServices.layer),
    Layer.provideMerge(Logger.layer([Logger.withConsoleLog(Logger.formatLogFmt)])),
  ),
)

const agent = { kind: "agent", name: "selection" } as const

const listeningPort = DevToolsClients.use((clients) =>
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

it.live("a committed selection whose client departs fails with its revision and attribution retained and logged", () =>
  Effect.gen(function* () {
    const { lines } = yield* withLogLines(
      Effect.gen(function* () {
        const clients = yield* DevToolsClients
        const writes = yield* SessionWrites
        const poller = yield* MetricsPoller
        const gate = yield* SelectionGate.SelectionGate
        const port = yield* listeningPort

        yield* SelectionGate.connectFirst(port)

        const secondScope = yield* Scope.make()

        yield* Effect.addFinalizer(() => Scope.close(secondScope, Exit.void))
        yield* connectMetricsApp(port, [counter("second", 2)]).pipe(Scope.provide(secondScope))
        yield* SelectionGate.clientsWhere(2)

        const selecting = yield* writes.selectClient(agent, ClientId.make(2)).pipe(Effect.flip, Effect.forkScoped)

        yield* Deferred.await(gate.entered)
        yield* Scope.close(secondScope, Exit.void)

        const departed = yield* SelectionGate.clientsWhere(1)
        const outcome = yield* Fiber.join(selecting)
        const current = yield* poller.current
        const state = yield* writes.current

        expect(outcome).toEqual(ClientNotConnected.make({ clientId: ClientId.make(2) }))
        expect(departed.active).toEqual(Option.none())
        expect(MetricsFrame.frameClient(current.frame)).toEqual(Option.some(ClientId.make(1)))
        expect([
          state.revision,
          Option.map(state.last, (last) => ({ consumer: last.consumer, write: last.write, revision: last.revision })),
        ]).toEqual([
          SessionRevision.make(1),
          Option.some({ consumer: agent, write: "SelectClient", revision: SessionRevision.make(1) }),
        ])

        yield* Deferred.succeed(gate.release, undefined)
        const { active: maybeActive } = yield* clients.clients.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption))
        expect(maybeActive).toEqual(Option.none())
      }),
    )

    expect(
      Array.filter(lines, (line) =>
        line.includes('message="Client selection was applied, but the client left before metrics followed it"'),
      ),
    ).toEqual([
      'level=WARN message="Client selection was applied, but the client left before metrics followed it" session.write=SelectClient session.consumer=agent:selection session.revision=1 clientId=2 outcome=Departed',
    ])
  }),
)

it.live("cancelling an admitted selection keeps a later reset ordered after the selected client's follow", () =>
  Effect.gen(function* () {
    const writes = yield* SessionWrites
    const poller = yield* MetricsPoller
    const gate = yield* SelectionGate.SelectionGate
    const port = yield* listeningPort

    yield* SelectionGate.connectFirst(port)
    yield* connectMetricsApp(port, [counter("second", 2)], { unanswered: [1] })
    yield* SelectionGate.clientsWhere(2)

    const selecting = yield* writes.selectClient(agent, ClientId.make(2)).pipe(Effect.forkScoped)

    yield* Deferred.await(gate.entered)
    yield* Fiber.interrupt(selecting)

    const reset = yield* writes
      .resetMetrics({ kind: "agent", name: "reset" })
      .pipe(Effect.forkScoped({ startImmediately: true }))

    yield* Deferred.succeed(gate.release, undefined)

    const written = yield* Fiber.join(reset)
    const current = yield* poller.current
    const state = yield* writes.current

    expect([written.revision, written.result.status, current.status, current.frame]).toEqual([
      SessionRevision.make(2),
      PollingStatus.cases.Paused.make({ clientId: ClientId.make(2) }),
      PollingStatus.cases.Paused.make({ clientId: ClientId.make(2) }),
      MetricsFrame.MetricsFrame.cases.Empty.make({
        clientId: Option.some(ClientId.make(2)),
        selectionGeneration: MetricsFrame.SelectionGeneration.make(2),
      }),
    ])
    expect([
      state.revision,
      Option.map(state.last, (last) => ({ write: last.write, consumer: last.consumer })),
    ]).toEqual([
      SessionRevision.make(2),
      Option.some({ write: "ResetMetrics", consumer: { kind: "agent", name: "reset" } }),
    ])
  }),
)

it.live("a selection cancelled before admission never applies or stamps a write", () =>
  Effect.gen(function* () {
    const writes = yield* SessionWrites
    const poller = yield* MetricsPoller
    const gate = yield* SelectionGate.SelectionGate
    const port = yield* listeningPort

    yield* SelectionGate.connectFirst(port)
    yield* connectMetricsApp(port, [counter("second", 2)], { unanswered: [1] })
    yield* SelectionGate.clientsWhere(2)

    const first = yield* writes.selectClient(agent, ClientId.make(2)).pipe(Effect.forkScoped)

    yield* Deferred.await(gate.entered)

    const cancelled = yield* writes
      .selectClient({ kind: "agent", name: "cancelled" }, ClientId.make(1))
      .pipe(Effect.forkScoped({ startImmediately: true }))

    yield* Fiber.interrupt(cancelled)
    yield* Deferred.succeed(gate.release, undefined)
    yield* Fiber.join(first)

    const reset = yield* writes.resetMetrics(agent)
    const state = yield* writes.current

    const { status } = yield* poller.current
    expect([reset.revision, state.revision, reset.result.status, status]).toEqual([
      SessionRevision.make(2),
      SessionRevision.make(2),
      PollingStatus.cases.Paused.make({ clientId: ClientId.make(2) }),
      PollingStatus.cases.Paused.make({ clientId: ClientId.make(2) }),
    ])
  }),
)

it.live("closing the write service's scope interrupts an admitted follow even after its caller leaves", () =>
  Effect.gen(function* () {
    const gate = yield* SelectionGate.SelectionGate
    const port = yield* listeningPort
    const owner = yield* Scope.make()

    yield* Effect.addFinalizer(() => Scope.close(owner, Exit.void))

    const context = yield* sessionWritesLayer.pipe(Layer.fresh, Layer.buildWithScope(owner))
    const writes = Context.get(context, SessionWrites)

    yield* SelectionGate.connectFirst(port)
    yield* connectMetricsApp(port, [counter("second", 2)], { unanswered: [1] })
    yield* SelectionGate.clientsWhere(2)

    const selecting = yield* writes.selectClient(agent, ClientId.make(2)).pipe(Effect.forkScoped)

    yield* Deferred.await(gate.entered)
    yield* Fiber.interrupt(selecting)
    yield* Scope.close(owner, Exit.void)

    const { revision } = yield* writes.current
    expect(revision).toBe(SessionRevision.make(1))
    const { frame } = yield* MetricsPoller.use((poller) => poller.current)
    expect(MetricsFrame.frameClient(frame)).toEqual(Option.some(ClientId.make(1)))

    yield* Deferred.succeed(gate.release, undefined)
  }),
)
