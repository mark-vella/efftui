import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Stream from "effect/Stream"
import type * as DevToolsSchema from "effect/devtools/DevToolsSchema"
import * as AtomRegistry from "effect/reactivity/AtomRegistry"
import type { Subscription } from "xstate"

import { runAppOn } from "@efftui/app/runtime.ts"
import type { AppLayer } from "@efftui/app/runtime.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import { ServerStatus } from "@efftui/devtools/domain.ts"
import { metricsSection } from "@efftui/metrics/atoms.ts"
import type { metricsMachine, MetricsEvent } from "@efftui/metrics/machine.ts"
import { MetricsPoller } from "@efftui/metrics/poller.ts"
import { metricsCharts } from "@efftui/metrics/views/charts/atoms.ts"
import type { metricsChartsMachine } from "@efftui/metrics/views/charts/machine.ts"
import { chartsPane } from "@efftui/metrics/views/charts/pane.ts"
import { metricsTree } from "@efftui/metrics/views/tree/atoms.ts"
import type { metricsTreeMachine } from "@efftui/metrics/views/tree/machine.ts"
import { metricsTreePane } from "@efftui/metrics/views/tree/pane.ts"
import { metricsViewActors, syncMetricsChannels } from "@efftui/metrics/wiring.ts"
import { send, waitFor } from "@xstate/effect"
import type { EffectActor } from "@xstate/effect"

import { connectMetricsApp } from "./metrics-app.ts"

type SectionActor = EffectActor<typeof metricsMachine>

export type MetricsSection = {
  readonly section: SectionActor
  readonly tree: EffectActor<typeof metricsTreeMachine>
  readonly charts: EffectActor<typeof metricsChartsMachine>
}

/**
 * The Metrics section and its Tree and Charts views, wired as the app wires them, in a registry whose runtime shares
 * the services of the test, so the test reaches the same poller, clients server and command queue.
 */
export const startMetricsSection = Effect.gen(function* () {
  const services = yield* Effect.context<Layer.Success<AppLayer>>()

  const registry = yield* Effect.acquireRelease(
    Effect.sync(() => AtomRegistry.make({ initialValues: [runAppOn(Layer.succeedContext(services))] })),
    (created) => Effect.sync(() => created.dispose()),
  )

  yield* AtomRegistry.mount(registry, metricsSection.actor)
  yield* Effect.forEach(metricsViewActors, (actor) => AtomRegistry.mount(registry, actor), { discard: true })
  yield* syncMetricsChannels(registry)

  return {
    section: yield* AtomRegistry.getResult(registry, metricsSection.actor),
    tree: yield* AtomRegistry.getResult(registry, metricsTree.actor),
    charts: yield* AtomRegistry.getResult(registry, metricsCharts.actor),
  } satisfies MetricsSection
})

export const reach = (actor: SectionActor, predicate: (snapshot: ReturnType<SectionActor["getSnapshot"]>) => boolean) =>
  waitFor(actor, predicate, { timeout: "5 seconds" })

export const sendAll = (actor: SectionActor, events: ReadonlyArray<MetricsEvent>) =>
  Effect.forEach(events, (event) => send(actor, event), { discard: true })

export const startListening = DevToolsClients.use((clients) =>
  clients.start(0).pipe(
    Effect.andThen(
      clients.status.pipe(
        Stream.filter(ServerStatus.$is("Listening")),
        Stream.runHead,
        Effect.flatMap(Effect.fromOption),
        Effect.orDie,
      ),
    ),
    Effect.map((listening) => listening.port),
  ),
)

/** A body that leaves the Tree's metric list `rows` rows. */
export const listOf = (rows: number): MetricsEvent => ({
  type: "VIEWPORT.RESIZED",
  columns: 120,
  rows: rows < 12 ? rows + 4 : rows + 5,
})

/**
 * The Metrics section with a list of 10 rows, polling every 25 ms a connected client that reports `metrics`, once it
 * shows them all.
 */
export const startMetricsApp = Effect.fnUntraced(function* (metrics: ReadonlyArray<DevToolsSchema.Metric>) {
  const section = yield* startMetricsSection
  const poller = yield* MetricsPoller
  const port = yield* startListening

  yield* poller.setPollInterval(Duration.millis(25))
  yield* send(section.section, listOf(10))

  const app = yield* connectMetricsApp(port, metrics)

  yield* reach(section.section, (snapshot) => snapshot.context.views.length === metrics.length)

  return { metrics: section, app }
})

const probe: MetricsEvent = { type: "VIEW.COMMAND", command: { type: "VALUE.COPY" } }

const handledBy = Effect.fnUntraced(function* <Snapshot>(
  section: SectionActor,
  onReady: (ready: () => void) => Subscription,
  current: () => Snapshot,
  events: ReadonlyArray<MetricsEvent>,
) {
  const handled = yield* Deferred.make<Snapshot>()

  yield* Effect.acquireRelease(
    Effect.sync(() => onReady(() => Deferred.doneUnsafe(handled, Effect.succeed(current())))),
    (subscription) => Effect.sync(() => subscription.unsubscribe()),
  )
  yield* sendAll(section, [...events, probe])

  return yield* Deferred.await(handled).pipe(Effect.timeout("2 seconds"), Effect.orDie)
}, Effect.scoped)

/**
 * The Tree view's pane once it has acted on every event the section relayed before a copy sent after `events`, the
 * point a `y` pressed after those keys reads it at. The Tree must be the view the section shows, and the copy reaches
 * the command queue.
 */
export const treeAfter = ({ section, tree }: MetricsSection, events: ReadonlyArray<MetricsEvent>) =>
  Effect.map(
    handledBy(
      section,
      (ready) => tree.on("REQUEST.READY", ready),
      () => tree.getSnapshot(),
      events,
    ),
    ({ context }) => metricsTreePane(context.facts, context),
  )

/** `treeAfter` for the Charts view, which must be the view the section shows. */
export const chartsAfter = ({ section, charts }: MetricsSection, events: ReadonlyArray<MetricsEvent>) =>
  Effect.map(
    handledBy(
      section,
      (ready) => charts.on("REQUEST.READY", ready),
      () => charts.getSnapshot(),
      events,
    ),
    ({ context }) => chartsPane(context.facts, context),
  )
