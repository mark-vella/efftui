import * as DateTime from "effect/DateTime"
import type * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import type * as AsyncResult from "effect/reactivity/AsyncResult"
import * as Command from "effect/ui/Command"
import * as Component from "effect/ui/Component"
import * as Mount from "effect/ui/Mount"
import * as Subscription from "effect/ui/Subscription"
import * as UiSchema from "effect/ui/UiSchema"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import { Pane } from "@efftui/app/machine.ts"
import { Viewport } from "@efftui/app/scroll.ts"
import * as CommandRequests from "@efftui/commands/CommandRequests.ts"
import { RequestCommand, requestCommandLayer } from "@efftui/commands/RequestCommand.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import { ClientInfo } from "@efftui/devtools/domain.ts"
import { onCommands } from "@efftui/keymap/KeyCommands.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { crashedPane } from "@efftui/ui/crashed-pane.ts"
import { Measure } from "@efftui/ui/measured.ts"
import * as Shared from "@efftui/ui/shared.ts"

import * as Facts from "./facts.ts"
import { MetricsPoller } from "./poller.ts"
import { PolledMetrics } from "./polling.ts"
import * as State from "./state.ts"
import { ChartsPane } from "./views/charts/ChartsPane.ts"
import { MetricsPane } from "./views/tree/MetricsPane.ts"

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
  RequestedCommand: { request: CommandRequests.CommandRequest },
  CompletedWritePolling: {},
})

export type MetricsModel = typeof MetricsModel.Type

export const MetricsModel = Schema.Struct({
  ...Facts.MetricsFacts.fields,
  shown: Facts.MetricsView,
  writing: Schema.Boolean,
})

const PollingWrite = Schema.TaggedUnion({
  Reset: {},
  Resume: {},
  SetInterval: { interval: Schema.Duration },
})

class WritePolling extends Command.Service<WritePolling>()("metrics/WritePolling", {
  args: { write: PollingWrite },
  success: MetricsMessage,
}) {}

const writePollingLayer = WritePolling.toLayer(
  Effect.gen(function* () {
    const writes = yield* SessionWrites
    const requests = yield* CommandRequests.CommandRequests

    const setPolling = (polling: Parameters<typeof writes.setPolling>[1]) =>
      writes
        .setPolling(tuiConsumer, polling)
        .pipe(Effect.catchTags({ "MetricsPoller.InvalidPollInterval": Effect.die }), Effect.asVoid)

    const written = PollingWrite.match({
      Reset: () => Effect.asVoid(writes.resetMetrics(tuiConsumer)),
      Resume: () => setPolling({ interval: Option.none(), paused: Option.some(false) }),
      SetInterval: (chosen) => setPolling({ interval: Option.some(chosen.interval), paused: Option.none() }),
    })

    return (args) =>
      written(args.write).pipe(
        CommandRequests.reportSessionFailure,
        Effect.provideService(CommandRequests.CommandRequests, requests),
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
  props: Schema.Struct({ view: Facts.MetricsView, focus: Pane, active: Schema.Boolean }),
  model: MetricsModel,
  message: MetricsMessage,
  reads: { theme: Shared.Palette },
  children: ({ model, props }) => {
    const { shown, writing: _writing, ...facts } = model
    const { focus, active } = props

    const onEmit = {
      Requested: (event: { readonly request: CommandRequests.CommandRequest }) =>
        MetricsMessage.RequestedCommand(event),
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
    init: ($) => ({ ...Facts.noFacts, shown: $.props.view, writing: false }),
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
    view: (h, model) => {
      const placed = {
        fallback: (crash: AsyncResult.Failure<never, unknown>) => crashedPane({ h, theme: h.reads.theme, crash }),
      }

      return h.box
        .style({ flexGrow: 1, flexDirection: "row", overflow: "hidden" })
        .onMount(Measure().pipe(Mount.map((body) => MetricsMessage.ResizedBody({ body }))))
        .children(
          Match.value(model.shown).pipe(
            Match.when("tree", () => h.children.tree(placed)),
            Match.when("charts", () => h.children.charts(placed)),
            Match.exhaustive,
          ),
        )
    },
  })
  .pipe(Component.provide([writePollingLayer, requestCommandLayer]))
