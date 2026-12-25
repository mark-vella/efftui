import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"

import { DevToolsClients, devToolsClientsLayer } from "@efftui/devtools/clients.ts"
import { ClientId } from "@efftui/devtools/domain.ts"
import { frameClient } from "@efftui/metrics/frame.ts"
import { MetricsPoller, metricsPollerLayer } from "@efftui/metrics/poller.ts"
import { spanStoreLayer } from "@efftui/tracer/SpanStore.ts"

import { connectMetricsApp, counter } from "./metrics-app.ts"

export class SelectionGate extends Context.Service<
  SelectionGate,
  {
    readonly entered: Deferred.Deferred<void>
    readonly release: Deferred.Deferred<void>
  }
>()("@markvella/efftui/testing/selection-gate/SelectionGate") {}

export const selectionGateLayer = Layer.effect(
  SelectionGate,
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>()
    const release = yield* Deferred.make<void>()

    return SelectionGate.of({ entered, release })
  }),
)

const delayed = (gate: SelectionGate["Service"]) =>
  Layer.effect(
    DevToolsClients,
    Effect.gen(function* () {
      const clients = yield* DevToolsClients

      return DevToolsClients.of({
        ...clients,
        clients: clients.clients.pipe(
          Stream.tap((view) =>
            Option.contains(view.active, ClientId.make(2))
              ? Deferred.succeed(gate.entered, undefined).pipe(Effect.andThen(Deferred.await(gate.release)))
              : Effect.void,
          ),
        ),
      })
    }),
  ).pipe(Layer.provide(devToolsClientsLayer))

export const gatedSelectionWith = (gate: SelectionGate["Service"]) =>
  Layer.mergeAll(devToolsClientsLayer, spanStoreLayer, metricsPollerLayer.pipe(Layer.provide(delayed(gate))))

export const gatedSelection = SelectionGate.pipe(
  Effect.map(gatedSelectionWith),
  Layer.unwrap,
  Layer.provideMerge(selectionGateLayer),
)

export const clientsWhere = (count: number) =>
  DevToolsClients.use((clients) =>
    clients.clients.pipe(
      Stream.filter((view) => view.clients.length === count),
      Stream.runHead,
      Effect.flatMap(Effect.fromOption),
    ),
  )

export const connectFirst = Effect.fnUntraced(function* (port: number) {
  const poller = yield* MetricsPoller

  yield* connectMetricsApp(port, [counter("first", 1)])
  yield* poller.changes.pipe(
    Stream.filter((state) => Option.contains(frameClient(state.frame), ClientId.make(1))),
    Stream.runHead,
  )
})
