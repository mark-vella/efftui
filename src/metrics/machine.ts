import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as HashMap from "effect/HashMap"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as Struct from "effect/Struct"
import type { EventFromLogic } from "xstate"

import { Viewport } from "@efftui/app/scroll.ts"
import { CommandRequest, CommandRequests, reportSessionFailure } from "@efftui/commands/CommandRequests.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import { ClientInfo } from "@efftui/devtools/domain.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { createEffectLogic, createEffectEventStreamLogic, setupEffect } from "@xstate/effect"

import { MetricsFacts, MetricsView, noFacts } from "./facts.ts"
import { MetricsPoller } from "./poller.ts"
import { PolledMetrics } from "./polling.ts"
import * as State from "./state.ts"

const pollAt = (preset: Option.Option<Duration.Duration>) =>
  Option.match(preset, {
    onNone: () => undefined,
    onSome: (interval) => ({ target: "settingInterval" as const, input: { interval } }),
  })

const polledChanges = createEffectEventStreamLogic(
  Stream.unwrap(
    MetricsPoller.useSync((poller) =>
      poller.changes.pipe(Stream.map((polled) => ({ type: "POLLED.CHANGED" as const, ...polled }))),
    ),
  ),
)

const intervalChanges = createEffectEventStreamLogic(
  Stream.unwrap(
    MetricsPoller.useSync((poller) =>
      poller.pollInterval.pipe(Stream.map((interval) => ({ type: "INTERVAL.CHANGED" as const, interval }))),
    ),
  ),
)

const clientsChanges = createEffectEventStreamLogic(
  Stream.unwrap(
    DevToolsClients.useSync((clients) =>
      clients.clients.pipe(Stream.map((view) => ({ type: "CLIENTS.CHANGED" as const, clients: view.clients }))),
    ),
  ),
)

const clockTicks = createEffectEventStreamLogic(
  Stream.fromEffectSchedule(DateTime.now, Schedule.spaced(Duration.seconds(1))).pipe(
    Stream.map((now) => ({ type: "CLOCK.TICKED" as const, now })),
  ),
)

const resetMetrics = createEffectLogic(
  SessionWrites.use((writes) => writes.resetMetrics(tuiConsumer)).pipe(reportSessionFailure),
)

const resumePolling = createEffectLogic(
  SessionWrites.use((writes) =>
    writes.setPolling(tuiConsumer, { interval: Option.none(), paused: Option.some(false) }),
  ).pipe(Effect.catchTag("MetricsPoller.InvalidPollInterval", Effect.die), reportSessionFailure),
)

const ChosenInterval = Schema.Struct({ interval: Schema.Duration })

const setPollInterval = createEffectLogic({
  schemas: { input: ChosenInterval },
  effect: ({ input }) =>
    SessionWrites.use((writes) =>
      writes.setPolling(tuiConsumer, { interval: Option.some(input.interval), paused: Option.none() }),
    ).pipe(Effect.catchTag("MetricsPoller.InvalidPollInterval", Effect.die), reportSessionFailure),
})

const DetailsScroll = Schema.Literals(["DETAILS.SCROLL_DOWN", "DETAILS.SCROLL_UP"])

const RequestCommand = Schema.Literals(["VALUE.COPY", "DETAILS.COPY", "LOCATION.REVEAL"])

const ViewCommand = Schema.Struct({ type: Schema.Union([DetailsScroll, RequestCommand]) })

export type ViewCommand = typeof ViewCommand.Type

export const RelayedCommand = Schema.Struct({
  view: MetricsView,
  command: Schema.Union([
    Schema.Struct({ type: DetailsScroll }),
    Schema.Struct({ type: RequestCommand, seq: Schema.Int }),
  ]),
})

type RelayedCommand = typeof RelayedCommand.Type

const relayed = (
  view: MetricsView,
  command: RelayedCommand["command"],
): RelayedCommand & { readonly type: "VIEW.COMMAND" } => ({ type: "VIEW.COMMAND", view, command })

const RequestReady = Schema.Struct({ seq: Schema.Int, request: CommandRequest })

const OrderedRequests = Schema.Struct({
  next: Schema.Int,
  submitted: Schema.Int,
  pending: Schema.HashMap(Schema.Int, CommandRequest),
})

type OrderedRequests = typeof OrderedRequests.Type

const MetricsContext = Schema.Struct({ ...MetricsFacts.fields, shown: MetricsView, requests: OrderedRequests })

type MetricsContext = typeof MetricsContext.Type

export const factsOf = (context: MetricsContext): MetricsFacts => Struct.omit(context, ["shown", "requests"])

const releasable = ({ submitted, pending }: OrderedRequests) =>
  Array.unfold(submitted, (seq) =>
    pending.pipe(
      HashMap.get(seq),
      Option.map((request) => [{ seq, request }, seq + 1] as const),
    ),
  )

const decodeRequest = Function.flow(Schema.decodeUnknownResult(CommandRequest), Result.getOrThrow)

const NoPayload = Schema.Struct({})

export const metricsMachine = setupEffect({
  schemas: {
    context: MetricsContext,
    events: {
      "POLLED.CHANGED": PolledMetrics,
      "INTERVAL.CHANGED": ChosenInterval,
      "CLIENTS.CHANGED": Schema.Struct({ clients: Schema.Array(ClientInfo) }),
      "CLOCK.TICKED": Schema.Struct({ now: Schema.DateTimeUtc }),
      "VIEW.SHOWN": Schema.Struct({ view: MetricsView }),
      "VIEWPORT.RESIZED": Viewport,
      "CURSOR.NEXT": NoPayload,
      "CURSOR.PREV": NoPayload,
      "CHART.NEXT": NoPayload,
      "CHART.PREV": NoPayload,
      "METRIC.EXPAND": NoPayload,
      "METRIC.COLLAPSE": NoPayload,
      "METRICS.RESET": NoPayload,
      "POLLING.RESUME": NoPayload,
      "INTERVAL.SLOWER": NoPayload,
      "INTERVAL.FASTER": NoPayload,
      "VIEW.COMMAND": Schema.Struct({ command: ViewCommand }),
      "REQUEST.READY": RequestReady,
    },
    emitted: { "VIEW.COMMAND": RelayedCommand },
  },
  actions: {
    submitRequest: ({ params }: { readonly params?: unknown }) =>
      CommandRequests.use((requests) => requests.request(decodeRequest(params))),
  },
  actors: {
    polledChanges,
    intervalChanges,
    clientsChanges,
    clockTicks,
    resetMetrics,
    resumePolling,
    setPollInterval,
  },
  states: {
    settingInterval: { schemas: { input: ChosenInterval } },
  },
}).createMachine({
  id: "metrics",
  context: { ...noFacts, shown: "tree", requests: { next: 0, submitted: 0, pending: HashMap.empty() } },
  invoke: [{ src: "polledChanges" }, { src: "intervalChanges" }, { src: "clientsChanges" }, { src: "clockTicks" }],
  on: {
    "POLLED.CHANGED": ({ event }) => ({ context: State.polledChanged(event) }),
    "INTERVAL.CHANGED": ({ event }) => ({ context: { interval: event.interval } }),
    "CLIENTS.CHANGED": ({ event }) => ({ context: { clients: event.clients } }),
    "CLOCK.TICKED": ({ event }) => ({ context: { now: Option.some(event.now) } }),
    "VIEW.SHOWN": ({ event }) => ({ context: { shown: event.view } }),
    "VIEWPORT.RESIZED": ({ event }) => ({ context: { body: event } }),
    "CURSOR.NEXT": ({ context }) => ({ context: State.cursorMoved(context, 1) }),
    "CURSOR.PREV": ({ context }) => ({ context: State.cursorMoved(context, -1) }),
    "CHART.NEXT": ({ context }) => ({ context: State.chartMoved(context, 1) }),
    "CHART.PREV": ({ context }) => ({ context: State.chartMoved(context, -1) }),
    "METRIC.EXPAND": ({ context }) => ({ context: State.metricExpanded(context) }),
    "METRIC.COLLAPSE": ({ context }) => ({ context: State.metricCollapsed(context) }),
    "VIEW.COMMAND": ({ context, event }, enq) =>
      Match.value(event.command.type).pipe(
        Match.when(Schema.is(DetailsScroll), (type) => {
          enq.emit(relayed(context.shown, { type }))
        }),
        Match.when(Schema.is(RequestCommand), (type) => {
          enq.emit(relayed(context.shown, { type, seq: context.requests.next }))

          return { context: { requests: { ...context.requests, next: context.requests.next + 1 } } }
        }),
        Match.exhaustive,
      ),
    "REQUEST.READY": (args, enq) => {
      const { requests } = args.context

      if (args.event.seq < requests.submitted || args.event.seq >= requests.next) {
        return undefined
      }

      const stored = { ...requests, pending: HashMap.set(requests.pending, args.event.seq, args.event.request) }
      const run = releasable(stored)

      for (const { request } of run) {
        enq(args.actions.submitRequest, { ...args, params: request })
      }

      return {
        context: {
          requests: {
            ...stored,
            submitted: stored.submitted + run.length,
            pending: HashMap.removeMany(
              stored.pending,
              Array.map(run, ({ seq }) => seq),
            ),
          },
        },
      }
    },
  },
  initial: "idle",
  states: {
    idle: {
      on: {
        "METRICS.RESET": { target: "resetting" },
        "POLLING.RESUME": { target: "resuming" },
        "INTERVAL.SLOWER": ({ context }) => context.interval.pipe(State.slowerPreset, pollAt),
        "INTERVAL.FASTER": ({ context }) => context.interval.pipe(State.fasterPreset, pollAt),
      },
    },
    resetting: {
      invoke: { src: "resetMetrics", onDone: { target: "idle" }, onError: { target: "idle" } },
    },
    resuming: {
      invoke: { src: "resumePolling", onDone: { target: "idle" }, onError: { target: "idle" } },
    },
    settingInterval: {
      invoke: {
        src: "setPollInterval",
        input: ({ input }) => input,
        onDone: { target: "idle" },
        onError: { target: "idle" },
      },
    },
  },
})

export type MetricsEvent = EventFromLogic<typeof metricsMachine>
