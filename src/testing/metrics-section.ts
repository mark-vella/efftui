import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import type * as DevToolsSchema from "effect/devtools/DevToolsSchema"
import * as TestHost from "effect/ui/testing/TestHost"

import { DevToolsClients } from "@efftui/devtools/clients.ts"
import { ServerStatus } from "@efftui/devtools/domain.ts"
import type { CommandId } from "@efftui/keymap/keybind.ts"
import type { MetricsView } from "@efftui/metrics/facts.ts"
import { MetricsPoller } from "@efftui/metrics/poller.ts"
import { chartsPane } from "@efftui/metrics/views/charts/pane.ts"
import { ChartsState } from "@efftui/metrics/views/charts/state.ts"
import { metricsTreePane } from "@efftui/metrics/views/tree/pane.ts"
import { TreeState } from "@efftui/metrics/views/tree/state.ts"
import { MetricsMessage, MetricsSection } from "@efftui/metrics/wiring.ts"

import { modelOf, press, reach } from "./component.ts"
import { connectMetricsApp } from "./metrics-app.ts"

/** The Metrics section, showing its Tree on the current surface and listening for commands. */
export const mountMetricsSection = TestHost.mount(MetricsSection, { view: "tree", focus: "main", active: true }).pipe(
  Effect.tap(() => TestHost.settle),
)

export type MountedSection = Effect.Success<typeof mountMetricsSection>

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

/** Gives the section a body that leaves the Tree's metric list `rows` rows. */
export const listRows: {
  (rows: number): (section: MountedSection) => Effect.Effect<void>
  (section: MountedSection, rows: number): Effect.Effect<void>
} = Function.dual(2, (section: MountedSection, rows: number) =>
  Effect.sync(() =>
    section.send(MetricsMessage.ResizedBody({ body: { columns: 120, rows: rows < 12 ? rows + 4 : rows + 5 } })),
  ),
)

export const showView: {
  (view: MetricsView): (section: MountedSection) => Effect.Effect<void>
  (section: MountedSection, view: MetricsView): Effect.Effect<void>
} = Function.dual(2, (section: MountedSection, view: MetricsView) =>
  Effect.sync(() => section.setProps({ view, focus: "main", active: true })),
)

/**
 * The Metrics section with a list of 10 rows, polling every 25 ms a connected client that reports `metrics`, once it
 * shows them all.
 */
export const startMetricsApp = Effect.fnUntraced(function* (metrics: ReadonlyArray<DevToolsSchema.Metric>) {
  const section = yield* mountMetricsSection
  const poller = yield* MetricsPoller
  const port = yield* startListening

  yield* poller.setPollInterval(Duration.millis(25))
  yield* listRows(section, 10)

  const app = yield* connectMetricsApp(port, metrics)

  yield* reach(section, (model) => model.views.length === metrics.length)

  return { section, app }
})

const treeState = Schema.decodeUnknownOption(Schema.toType(TreeState))

const chartsState = Schema.decodeUnknownOption(Schema.toType(ChartsState))

/** The Model `child` has now, which only the log of the mount holds. */
const childModel = (section: MountedSection, child: string) =>
  Array.findLast(section.log(), (entry) =>
    Match.value(entry).pipe(
      Match.tag("Mounted", "Update", (logged) =>
        logged.path === `${section.path}/${child}[]` ? Option.some(logged.model) : Option.none(),
      ),
      Match.orElse(() => Option.none()),
    ),
  )

const settledAfter = (commands: ReadonlyArray<CommandId>) => press(...commands).pipe(Effect.andThen(TestHost.settle))

/** The Tree's pane once the section has acted on `commands`. */
export const treeAfter = Effect.fnUntraced(function* (section: MountedSection, commands: ReadonlyArray<CommandId>) {
  yield* settledAfter(commands)

  return metricsTreePane(
    modelOf(section),
    childModel(section, "MetricsPane").pipe(Option.flatMap(treeState), Option.getOrThrow),
  )
})

/** The Charts' pane once the section has acted on `commands`. */
export const chartsAfter = Effect.fnUntraced(function* (section: MountedSection, commands: ReadonlyArray<CommandId>) {
  yield* settledAfter(commands)

  return chartsPane(
    modelOf(section),
    childModel(section, "ChartsPane").pipe(Option.flatMap(chartsState), Option.getOrThrow),
  )
})

/** Sends the Tree a message that its update cannot read, so that it crashes. */
export const crashTree = Effect.fnUntraced(function* (section: MountedSection) {
  const tree = Array.findFirst(section.log(), (entry) =>
    Match.value(entry).pipe(
      Match.tag("Mounted", (mounted) =>
        mounted.path === `${section.path}/MetricsPane[]` ? Option.some(mounted.instance) : Option.none(),
      ),
      Match.orElse(() => Option.none()),
    ),
  ).pipe(
    Option.flatMap((id) => Option.fromUndefinedOr(section.instance(id))),
    Option.getOrThrow,
  )

  yield* tree.dispatch({})
})
