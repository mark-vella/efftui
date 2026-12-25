import * as Array from "effect/Array"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Function from "effect/Function"
import * as HashMap from "effect/HashMap"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as Struct from "effect/Struct"

import { DebugAuthority } from "@efftui/debugger/DebugAuthority.ts"
import type { DebuggerUpdate } from "@efftui/debugger/DebugAuthority.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import type { ClientsView, ServerStatus } from "@efftui/devtools/domain.ts"
import { MetricsPoller } from "@efftui/metrics/poller.ts"
import { PollingStatus } from "@efftui/metrics/polling.ts"
import type { PolledMetrics } from "@efftui/metrics/polling.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { consumerLabel } from "@efftui/session/consumer.ts"
import type { Consumer } from "@efftui/session/consumer.ts"
import type { Projection } from "@efftui/session/projection.ts"
import { SpanStore, throttledTrees } from "@efftui/tracer/SpanStore.ts"
import type { SpanTree } from "@efftui/tracer/SpanTree.ts"

import type * as Api from "./Api.ts"
import { SessionEndpoint } from "./SessionEndpoint.ts"
import { ingestStatusOf } from "./ingest.ts"
import * as Views from "./views.ts"

/** How many events a subscriber may fall behind before it gets `resync.required` and its stream closes. */
export const EventSubscriberCapacity = Context.Reference<number>("efftui/server/EventSubscriberCapacity", {
  defaultValue: () => 4096,
})

export const HeartbeatInterval = Context.Reference<Duration.Duration>("efftui/server/HeartbeatInterval", {
  defaultValue: () => Duration.seconds(10),
})

/** Completes when the session API starts to close, so open event streams end instead of holding up its shutdown. */
export class EventStreamsClosing extends Context.Service<EventStreamsClosing, Deferred.Deferred<void>>()(
  "@markvella/efftui/server/events/EventStreamsClosing",
) {}

export const eventStreamsClosingLayer = Layer.effect(EventStreamsClosing, Deferred.make<void>())

/** Completes the signal when its scope closes. */
export const eventStreamsClosingOnCloseLayer = Layer.effectDiscard(
  EventStreamsClosing.use((closing) => Effect.addFinalizer(() => Deferred.succeed(closing, undefined))),
)

/** How many event streams are open under each consumer label, counted for each stream's whole life. */
export class EventStreamConsumers extends Context.Service<
  EventStreamConsumers,
  {
    /** Counts one stream open under `consumer` until the scope closes. */
    readonly opened: (consumer: Consumer) => Effect.Effect<void, never, Scope.Scope>
    readonly streaming: (consumer: Consumer) => Effect.Effect<boolean>
  }
>()("@markvella/efftui/server/events/EventStreamConsumers") {}

export const eventStreamConsumersLayer = Layer.effect(
  EventStreamConsumers,
  Effect.gen(function* () {
    const open = yield* Ref.make(HashMap.empty<string, number>())

    const counted = (consumer: Consumer, by: number) =>
      Ref.update(open, (counts) =>
        HashMap.modifyAt(counts, consumerLabel(consumer), (maybeCount) =>
          maybeCount.pipe(
            Option.getOrElse(() => 0),
            (count) => Option.some(count + by),
            Option.filter((next) => next > 0),
          ),
        ),
      )

    const opened = Effect.fn("EventStreamConsumers.opened")(function* (consumer: Consumer) {
      yield* Effect.annotateCurrentSpan("session.consumer", consumerLabel(consumer))
      yield* Effect.acquireRelease(counted(consumer, 1), () => counted(consumer, -1))
    })

    const streaming = Effect.fn("EventStreamConsumers.streaming")(function* (consumer: Consumer) {
      yield* Effect.annotateCurrentSpan("session.consumer", consumerLabel(consumer))

      return yield* Ref.get(open).pipe(Effect.map(HashMap.has(consumerLabel(consumer))))
    })

    return EventStreamConsumers.of({ opened, streaming })
  }),
)

type Body<E = Api.SessionEvent> = E extends unknown ? Omit<E, "instanceId" | "seq"> : never

type Change = Exclude<Body, { readonly type: "session.snapshot" | "heartbeat" | "resync.required" }>

const topicOf = {
  "clients.updated": "clients",
  "metrics.frame": "metrics",
  "metrics.stalled": "metrics",
  "polling.updated": "polling",
  "debugger.updated": "debugger",
  "spans.changed": "spans",
  "ingest.status": "ingest",
} as const satisfies { readonly [Type in Change["type"]]: Api.EventTopic }

type PollerState = { readonly polled: PolledMetrics; readonly interval: Duration.Duration }

type Current = {
  readonly ingest: Projection<ServerStatus>
  readonly clients: Projection<ClientsView>
  readonly poller: Projection<PollerState>
  readonly debugStatus: Projection<DebuggerUpdate>
  readonly spans: Api.SpansRevision
}

type Observed = Data.TaggedEnum<{
  Ingest: { readonly status: Projection<ServerStatus> }
  Clients: { readonly view: Projection<ClientsView> }
  Poller: { readonly poller: Projection<PollerState> }
  Debugger: { readonly update: Projection<DebuggerUpdate> }
  Spans: { readonly tree: SpanTree }
}>

const Observed = Data.taggedEnum<Observed>()

type Feed = Data.TaggedEnum<{
  Collecting: { readonly seen: Partial<Current> }
  Live: { readonly current: Current }
}>

const Feed = Data.taggedEnum<Feed>()

const spansRevision = (tree: SpanTree): Api.SpansRevision => ({ treeRevision: tree.clears, evicted: tree.evicted })

const recorded: (observed: Observed) => Partial<Current> = Observed.$match({
  Ingest: (ingest) => ({ ingest: ingest.status }),
  Clients: (clients) => ({ clients: clients.view }),
  Poller: (polled) => ({ poller: polled.poller }),
  Debugger: (published) => ({ debugStatus: published.update }),
  Spans: (spans) => ({ spans: spansRevision(spans.tree) }),
})

const complete = (seen: Partial<Current>): Option.Option<Current> => {
  const { ingest, clients, poller, debugStatus, spans } = seen

  return ingest === undefined ||
    clients === undefined ||
    poller === undefined ||
    debugStatus === undefined ||
    spans === undefined
    ? Option.none()
    : Option.some({ ingest, clients, poller, debugStatus, spans })
}

const framed = (detail: Api.MetricsDetail) => (polled: PolledMetrics) =>
  detail === "complete"
    ? Views.completeMetricsView(polled)
    : Function.pipe(polled, Views.metricsView({ limit: Views.DefaultSeriesLimit }))

type Step = {
  readonly before: Current
  readonly after: Current
  readonly frame: (polled: PolledMetrics) => Api.MetricsView
}

const pollingChanges = (step: Step): ReadonlyArray<Change> => {
  const {
    revision,
    value: { polled, interval },
  } = step.after.poller

  const projection = {
    revision,
    polling: Views.pollingView({ status: polled.status, interval }),
    metrics: step.frame(polled),
  }

  const prior = step.before.poller.value

  const updated: ReadonlyArray<Change> = Equal.equals(
    projection.polling,
    Views.pollingView({ status: prior.polled.status, interval: prior.interval }),
  )
    ? []
    : [{ type: "polling.updated", ...projection }]

  const stalled: ReadonlyArray<Change> =
    PollingStatus.guards.Stalled(polled.status) && !PollingStatus.guards.Stalled(prior.polled.status)
      ? [{ type: "metrics.stalled", clientId: polled.status.clientId }]
      : []

  const frames: ReadonlyArray<Change> =
    polled.frame === prior.polled.frame ? [] : [{ type: "metrics.frame", ...projection }]

  return [...updated, ...stalled, ...frames]
}

const changesOf = (observed: Observed, step: Step): ReadonlyArray<Change> =>
  Match.value(observed).pipe(
    Match.withReturnType<ReadonlyArray<Change>>(),
    Match.tagsExhaustive({
      Ingest: (ingest) => [
        { type: "ingest.status", revision: ingest.status.revision, ingestStatus: ingestStatusOf(ingest.status.value) },
      ],
      Clients: (clients) => [
        { type: "clients.updated", revision: clients.view.revision, clients: Views.clientsPage(clients.view.value) },
      ],
      Poller: () => pollingChanges(step),
      Debugger: (published) => [
        {
          type: "debugger.updated",
          revision: published.update.revision,
          debugger: published.update.value.status,
          change: published.update.value.change,
        },
      ],
      Spans: (spans) => [{ type: "spans.changed", spans: spansRevision(spans.tree) }],
    }),
  )

class Overflowed extends Schema.TaggedError<Overflowed, { readonly brand: unique symbol }>()(
  "SessionEvents.Overflowed",
  { capacity: Schema.Int },
) {
  override get message() {
    return `The subscriber fell ${this.capacity} events behind`
  }
}

/**
 * The session's events for one subscriber, as `SessionEvent` describes them, limited to `topics` when given, with
 * metrics frames as `detail` asks.
 */
export const subscribe = Effect.fn("SessionEvents.subscribe")(function* (
  maybeTopics: Option.Option<ReadonlyArray<Api.EventTopic>>,
  detail: Api.MetricsDetail = "budgeted",
) {
  const endpoint = yield* SessionEndpoint
  const clients = yield* DevToolsClients
  const poller = yield* MetricsPoller
  const authority = yield* DebugAuthority
  const spans = yield* SpanStore
  const writes = yield* SessionWrites
  const capacity = yield* EventSubscriberCapacity
  const heartbeat = yield* HeartbeatInterval
  const frame = framed(detail)

  const sources: ReadonlyArray<Stream.Stream<Observed>> = [
    clients.observations.status.pipe(Stream.map((status) => Observed.Ingest({ status }))),
    clients.observations.clients.pipe(Stream.map((view) => Observed.Clients({ view }))),
    poller.observations.pipe(Stream.map((observation) => Observed.Poller({ poller: observation }))),
    authority.observations.pipe(Stream.map((update) => Observed.Debugger({ update }))),
    throttledTrees(spans.changes).pipe(Stream.map((tree) => Observed.Spans({ tree }))),
  ]

  const observed = Stream.mergeAll(sources, { concurrency: "unbounded" })

  const snapshot = (current: Current) =>
    writes.current.pipe(
      Effect.catchTags({ "Session.RequestFailed": Effect.die }),
      Effect.map((state): Body => ({
        type: "session.snapshot",
        info: Views.sessionInfo({ endpoint, status: current.ingest.value }),
        clients: Views.clientsPage(current.clients.value),
        polling: Views.pollingView({
          status: current.poller.value.polled.status,
          interval: current.poller.value.interval,
        }),
        metrics: frame(current.poller.value.polled),
        debugger: current.debugStatus.value.status,
        revisions: {
          ingest: current.ingest.revision,
          clients: current.clients.revision,
          poller: current.poller.revision,
          debugger: current.debugStatus.revision,
        },
        spans: current.spans,
        writes: state,
      })),
    )

  const step = (feed: Feed, next: Observed) =>
    Match.value(feed).pipe(
      Match.withReturnType<Effect.Effect<readonly [Feed, ReadonlyArray<Body>]>>(),
      Match.tagsExhaustive({
        Collecting: (collecting) => {
          const updated = { ...collecting.seen, ...recorded(next) }

          return Option.match(complete(updated), {
            onNone: () => Effect.succeed([Feed.Collecting({ seen: updated }), []]),
            onSome: (current) => snapshot(current).pipe(Effect.map((body) => [Feed.Live({ current }), [body]])),
          })
        },
        Live: (live) => {
          const after = { ...live.current, ...recorded(next) }

          const changes = Array.filter(changesOf(next, { before: live.current, after, frame }), (change) =>
            Option.match(maybeTopics, { onNone: () => true, onSome: Array.contains(topicOf[change.type]) }),
          )

          return Effect.succeed([Feed.Live({ current: after }), changes])
        },
      }),
    )

  return Stream.unwrap(
    Effect.gen(function* () {
      const snapshotEmitted = yield* Deferred.make<void>()
      const queue = yield* Queue.dropping<Body, Overflowed>(capacity)

      yield* observed.pipe(
        Stream.mapAccumEffect((): Feed => Feed.Collecting({ seen: {} }), step),
        Stream.runForEach((body) =>
          Queue.offer(queue, body).pipe(
            Effect.flatMap((offered) => (offered ? Effect.void : Overflowed.make({ capacity }))),
          ),
        ),
        Effect.catchTags({
          "SessionEvents.Overflowed": (overflowed) =>
            Effect.logWarning("Event reader fell behind; sending resync.required").pipe(
              Effect.annotateLogs({ capacity }),
              Effect.andThen(Queue.clear(queue)),
              Effect.andThen(Queue.fail(queue, overflowed)),
            ),
        }),
        Effect.catchCause((cause) => Queue.failCause(queue, cause)),
        Effect.forkScoped,
      )

      const bodies = Stream.fromQueue(queue).pipe(
        Stream.catchTags({
          "SessionEvents.Overflowed": (overflowed) =>
            Stream.succeed<Body>({ type: "resync.required", capacity: overflowed.capacity }),
        }),
      )

      const heartbeats = snapshotEmitted.pipe(
        Deferred.await,
        Stream.fromEffect,
        Stream.flatMap(() => Stream.tick(heartbeat).pipe(Stream.drop(1))),
        Stream.map((): Body => ({ type: "heartbeat" })),
      )

      return bodies.pipe(
        Stream.tap((body) =>
          body.type === "session.snapshot" ? Deferred.succeed(snapshotEmitted, undefined) : Effect.void,
        ),
        Stream.merge(heartbeats, { haltStrategy: "left" }),
        Stream.map((body, seq): Api.SessionEvent => Struct.assign(body, { instanceId: endpoint.id, seq })),
      )
    }),
  )
})
