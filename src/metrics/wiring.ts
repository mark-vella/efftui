import * as DateTime from "effect/DateTime"
import type * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import type * as Atom from "effect/reactivity/Atom"
import * as AtomRegistry from "effect/reactivity/AtomRegistry"
import * as Command from "effect/ui/Command"
import * as Component from "effect/ui/Component"
import * as Mount from "effect/ui/Mount"
import * as Subscription from "effect/ui/Subscription"
import * as UiSchema from "effect/ui/UiSchema"
import type { Subscription as Listener } from "xstate"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import { forwardValues, viewsAtom } from "@efftui/app/atoms.ts"
import { Pane } from "@efftui/app/machine.ts"
import { Viewport } from "@efftui/app/scroll.ts"
import { CommandRequest, CommandRequests, reportSessionFailure } from "@efftui/commands/CommandRequests.ts"
import { RequestCommand, requestCommandLayer } from "@efftui/commands/RequestCommand.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import { ClientInfo } from "@efftui/devtools/domain.ts"
import { onCommands } from "@efftui/keymap/KeyCommands.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { Measure } from "@efftui/ui/measured.ts"

import { metricsFactsAtom, metricsSection } from "./atoms.ts"
import { MetricsFacts, MetricsView, noFacts } from "./facts.ts"
import { RelayedCommand } from "./machine.ts"
import { MetricsPoller } from "./poller.ts"
import { PolledMetrics } from "./polling.ts"
import * as State from "./state.ts"
import { ChartsPane } from "./views/charts/ChartsPane.ts"
import { metricsCharts } from "./views/charts/atoms.ts"
import { MetricsPane } from "./views/tree/MetricsPane.ts"
import { metricsTree } from "./views/tree/atoms.ts"

type Message = typeof MetricsMessage.Type

export const MetricsMessage = UiSchema.TaggedEnum({
  ChangedPolled: { polled: PolledMetrics },
  ChangedInterval: { interval: Schema.Duration },
  ChangedClients: { clients: Schema.Array(ClientInfo) },
  PassedSecond: { now: Schema.DateTimeUtc },
  ChangedView: {},
  EndedRead: {},
  ResizedBody: { body: Viewport },
  MovedCursor: { by: Schema.Int },
  MovedChart: { by: Schema.Int },
  PressedExpand: {},
  PressedCollapse: {},
  PressedReset: {},
  PressedResume: {},
  PressedSlower: {},
  PressedFaster: {},
  RequestedCommand: { request: CommandRequest },
  CompletedWritePolling: {},
})

export type MetricsModel = typeof MetricsModel.Type

export const MetricsModel = Schema.Struct({ ...MetricsFacts.fields, shown: MetricsView, writing: Schema.Boolean })

const PollingWrite = Schema.TaggedUnion({
  Reset: {},
  Resume: {},
  SetInterval: { interval: Schema.Duration },
})

/** Clears the metrics, or changes whether or how often the session polls them. */
class WritePolling extends Command.Service<WritePolling>()("metrics/WritePolling", {
  args: { write: PollingWrite },
  success: MetricsMessage,
}) {}

const writePollingLayer = WritePolling.toLayer(
  Effect.gen(function* () {
    const writes = yield* SessionWrites
    const requests = yield* CommandRequests

    const setPolling = (polling: Parameters<typeof writes.setPolling>[1]) =>
      writes
        .setPolling(tuiConsumer, polling)
        .pipe(Effect.catchTag("MetricsPoller.InvalidPollInterval", Effect.die), Effect.asVoid)

    const written = PollingWrite.match({
      Reset: () => Effect.asVoid(writes.resetMetrics(tuiConsumer)),
      Resume: () => setPolling({ interval: Option.none(), paused: Option.some(false) }),
      SetInterval: (chosen) => setPolling({ interval: Option.some(chosen.interval), paused: Option.none() }),
    })

    return (args) =>
      written(args.write).pipe(
        reportSessionFailure,
        Effect.provideService(CommandRequests, requests),
        Effect.exit,
        Effect.as(MetricsMessage.CompletedWritePolling()),
      )
  }),
)

// The keymap matches all keys of one terminal read before any other fiber runs, so a yield outlasts the read.
const WaitForReadEnd = Command.make("metrics/WaitForReadEnd", {}, () =>
  Effect.as(Effect.yieldNow, MetricsMessage.EndedRead()),
)

const polledChanges = Subscription.make(
  "MetricsPoller.changes",
  MetricsPoller.pipe(
    Effect.map((poller) => Stream.map(poller.changes, (polled) => MetricsMessage.ChangedPolled({ polled }))),
    Stream.unwrap,
  ),
)

const intervalChanges = Subscription.make(
  "MetricsPoller.pollInterval",
  MetricsPoller.pipe(
    Effect.map((poller) => Stream.map(poller.pollInterval, (interval) => MetricsMessage.ChangedInterval({ interval }))),
    Stream.unwrap,
  ),
)

const clientChanges = Subscription.make(
  "DevToolsClients.clients",
  DevToolsClients.pipe(
    Effect.map((clients) =>
      Stream.map(clients.clients, (view) => MetricsMessage.ChangedClients({ clients: view.clients })),
    ),
    Stream.unwrap,
  ),
)

const seconds = Subscription.make(
  "seconds",
  Stream.fromEffectSchedule(DateTime.now, Schedule.spaced("1 second")).pipe(
    Stream.map((now) => MetricsMessage.PassedSecond({ now })),
  ),
)

/**
 * The Metrics section: what the session polled, the metric both views have selected, and the view on the screen. The
 * views get these facts as props and send their copies and reveals up, so one queue keeps all of them in key order.
 */
export const MetricsSection = OpenTui.component({
  name: "MetricsSection",
  props: Schema.Struct({ view: MetricsView, focus: Pane, active: Schema.Boolean }),
  model: MetricsModel,
  message: MetricsMessage,
  children: ({ model, props }) => {
    const { shown, writing: _writing, ...facts } = model
    const { focus, active } = props

    const onEmit = {
      Requested: (event: { readonly request: CommandRequest }) => MetricsMessage.RequestedCommand(event),
    }

    return {
      tree: Component.child(MetricsPane, {
        props: {
          ...facts,
          focus,
          active: active && shown === "tree",
          copies: focus === "details" && props.view === "tree" ? "detail" : "row",
        },
        onEmit,
      }),
      charts: Component.child(ChartsPane, {
        props: { ...facts, focus, active: active && shown === "charts" },
        onEmit,
      }),
    }
  },
})
  .make({
    init: ($) => ({ ...noFacts, shown: $.props.view, writing: false }),
    onPropsChange: (props, previous) => (props.view === previous.view ? undefined : MetricsMessage.ChangedView()),
    subscriptions: () => [
      polledChanges,
      intervalChanges,
      clientChanges,
      seconds,
      onCommands<Message>({
        [CommandMap.metric_next]: MetricsMessage.MovedCursor({ by: 1 }),
        [CommandMap.metric_prev]: MetricsMessage.MovedCursor({ by: -1 }),
        [CommandMap.metric_expand]: MetricsMessage.PressedExpand(),
        [CommandMap.metric_collapse]: MetricsMessage.PressedCollapse(),
        [CommandMap.chart_next]: MetricsMessage.MovedChart({ by: 1 }),
        [CommandMap.chart_prev]: MetricsMessage.MovedChart({ by: -1 }),
        [CommandMap.metrics_reset]: MetricsMessage.PressedReset(),
        [CommandMap.metrics_resume]: MetricsMessage.PressedResume(),
        [CommandMap.metrics_slower]: MetricsMessage.PressedSlower(),
        [CommandMap.metrics_faster]: MetricsMessage.PressedFaster(),
      }),
    ],
    update: ($, message) => {
      const { model } = $

      const writeWhenIdle = (requested: typeof PollingWrite.Type) =>
        model.writing ? model : $.evolve({ writing: true }).run(WritePolling.make({ write: requested }))

      const pollAt = (maybeInterval: Option.Option<Duration.Duration>) =>
        Option.match(maybeInterval, {
          onNone: () => model,
          onSome: (interval) => writeWhenIdle(PollingWrite.cases.SetInterval.make({ interval })),
        })

      return MetricsMessage.match(message, {
        ChangedPolled: (change) => $.evolve(State.polledChanged(change.polled)),
        ChangedInterval: (change) => $.evolve({ interval: change.interval }),
        ChangedClients: (change) => $.evolve({ clients: change.clients }),
        PassedSecond: (second) => $.evolve({ now: Option.some(second.now) }),
        ChangedView: () => $.run(WaitForReadEnd.make()),
        EndedRead: () => $.evolve({ shown: $.props.view }),
        ResizedBody: (resize) => $.evolve({ body: resize.body }),
        MovedCursor: (move) => $.evolve(State.cursorMoved(model, move.by)),
        MovedChart: (move) => $.evolve(State.chartMoved(model, move.by)),
        PressedExpand: () => $.evolve(State.metricExpanded(model)),
        PressedCollapse: () => $.evolve(State.metricCollapsed(model)),
        PressedReset: () => writeWhenIdle(PollingWrite.cases.Reset.make({})),
        PressedResume: () => writeWhenIdle(PollingWrite.cases.Resume.make({})),
        PressedSlower: () => pollAt(model.interval.pipe(State.slowerPreset)),
        PressedFaster: () => pollAt(model.interval.pipe(State.fasterPreset)),
        RequestedCommand: (requested) => $.run(RequestCommand.make({ request: requested.request })),
        CompletedWritePolling: () => $.evolve({ writing: false }),
      })
    },
    view: (h, model) =>
      h.box
        .style({ flexGrow: 1, flexDirection: "row", overflow: "hidden" })
        .onMount(Measure().pipe(Mount.map((body) => MetricsMessage.ResizedBody({ body }))))
        .children(
          Match.value(model.shown).pipe(
            Match.when("tree", () => h.children.tree()),
            Match.when("charts", () => h.children.charts()),
            Match.exhaustive,
          ),
        ),
  })
  .pipe(Component.provide([writePollingLayer, requestCommandLayer]))

export const metricsViewActors: ReadonlyArray<Atom.Atom<unknown>> = [metricsTree.actor, metricsCharts.actor]

const decodeRelayed = Function.flow(Schema.decodeUnknownResult(RelayedCommand), Result.getOrThrow)

const factsChanged = (facts: MetricsFacts) => ({ type: "FACTS.CHANGED" as const, facts })

const listening = (subscribe: () => Listener) =>
  Effect.acquireRelease(Effect.sync(subscribe), (subscription) => Effect.sync(() => subscription.unsubscribe()))

export const syncMetricsChannels = Effect.fn("syncMetricsChannels")(function* (registry: AtomRegistry.AtomRegistry) {
  yield* forwardValues(registry, viewsAtom, metricsSection.send, (views) => ({
    type: "VIEW.SHOWN" as const,
    view: views.metrics,
  }))
  yield* forwardValues(registry, metricsFactsAtom, metricsTree.send, factsChanged)
  yield* forwardValues(registry, metricsFactsAtom, metricsCharts.send, factsChanged)

  const section = yield* AtomRegistry.getResult(registry, metricsSection.actor)
  const tree = yield* AtomRegistry.getResult(registry, metricsTree.actor)
  const charts = yield* AtomRegistry.getResult(registry, metricsCharts.actor)

  yield* listening(() =>
    section.on("VIEW.COMMAND", (event) => {
      const { view, command } = decodeRelayed(event)

      Match.value(view).pipe(
        Match.when("tree", () => registry.set(metricsTree.send, command)),
        Match.when("charts", () => registry.set(metricsCharts.send, command)),
        Match.exhaustive,
      )
    }),
  )
  yield* listening(() => tree.on("REQUEST.READY", (ready) => registry.set(metricsSection.send, ready)))
  yield* listening(() => charts.on("REQUEST.READY", (ready) => registry.set(metricsSection.send, ready)))
})
