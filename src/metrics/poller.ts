import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as FiberHandle from "effect/FiberHandle"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schedule from "effect/Schedule"
import * as Semaphore from "effect/Semaphore"
import * as Stream from "effect/Stream"

import { DefaultPollIntervalMillis } from "@efftui/config/defaults.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import type { ClientId, ObservedSnapshot } from "@efftui/devtools/domain.ts"
import type { ClientNotConnected } from "@efftui/devtools/error.ts"
import type { SessionRequestFailed } from "@efftui/session/error.ts"
import * as Projection from "@efftui/session/projection.ts"

import { InvalidPollInterval } from "./error.ts"
import { emptyFrame, frameClient, frameViews, MetricsFrame, observedFrame, SelectionGeneration } from "./frame.ts"
import type { MetricView } from "./metric-view.ts"
import type { PolledMetrics } from "./polling.ts"
import { PollingStatus } from "./polling.ts"

export { DefaultPollIntervalMillis, PollIntervalMillis } from "@efftui/config/defaults.ts"

export const DefaultPollInterval = Duration.millis(DefaultPollIntervalMillis)

/** The interval `MetricsPoller` starts polling at (default 500 ms). */
export const InitialPollInterval = Context.Reference<Duration.Duration>("efftui/metrics/InitialPollInterval", {
  defaultValue: () => DefaultPollInterval,
})

/** How long a metrics request may go unanswered before polling is `Stalled` (default 2 s). */
export const MetricsRequestTimeout = Context.Reference<Duration.Duration>("efftui/metrics/MetricsRequestTimeout", {
  defaultValue: () => Duration.seconds(2),
})

const idle: PollingStatus = PollingStatus.cases.Idle.make({})

const polledBy = (clientId: ClientId): PollingStatus => PollingStatus.cases.Polling.make({ clientId })

const stallIfUnchanged =
  (before: MetricsFrame) =>
  ({ status, frame }: PolledMetrics): readonly [boolean, Option.Option<PolledMetrics>] =>
    frame === before && PollingStatus.guards.Polling(status)
      ? [true, Option.some({ status: PollingStatus.cases.Stalled.make({ clientId: status.clientId }), frame })]
      : [false, Option.none()]

const pausedStatus = PollingStatus.match({
  Idle: (status): PollingStatus => status,
  Polling: ({ clientId }): PollingStatus => PollingStatus.cases.Paused.make({ clientId }),
  Stalled: ({ clientId }): PollingStatus => PollingStatus.cases.Paused.make({ clientId }),
  Paused: (status): PollingStatus => status,
})

const recordingClient = PollingStatus.match({
  Idle: () => Option.none<ClientId>(),
  Polling: ({ clientId }) => Option.some(clientId),
  Stalled: ({ clientId }) => Option.some(clientId),
  Paused: () => Option.none<ClientId>(),
})

const records =
  (generation: SelectionGeneration, observed: ObservedSnapshot) =>
  ({ frame }: PolledMetrics) =>
    frame.selectionGeneration === generation &&
    MetricsFrame.match(frame, {
      Empty: () => false,
      Observed: ({ sampleId }) => sampleId >= observed.sampleId,
    })

const settlesRefresh = (generation: SelectionGeneration, observed: ObservedSnapshot) => (polled: PolledMetrics) =>
  records(generation, observed)(polled) ||
  polled.frame.selectionGeneration !== generation ||
  Option.isNone(recordingClient(polled.status))

/**
 * What a refresh got. `Recorded`: the active client's status and frame once its snapshot is in them. `Unrecorded`: a
 * client's snapshot that the frame does not hold, because the client is not the one polled, polling was paused, or the
 * active client changed before the snapshot was recorded.
 */
export type Refreshed = Data.TaggedEnum<{
  Recorded: { readonly polled: PolledMetrics }
  Unrecorded: { readonly snapshot: ObservedSnapshot }
}>

export const Refreshed = Data.taggedEnum<Refreshed>()

/**
 * Polls the active DevTools client for metrics, mirroring the VS Code extension's Metrics view.
 *
 * - `changes`: the current status and frame, then every change; `current`: the current status and frame, read without
 *   asking any client. `latest`: the current frame's views. `pollInterval`: the current value, then every change.
 * - Every snapshot the active client sends while it is polled, asked for or not, becomes the next frame, once. A series
 *   holds at most `SamplesPerSeries` samples.
 * - The active client is asked for a snapshot every `pollInterval`, which starts at `InitialPollInterval`. A request
 *   unanswered after `MetricsRequestTimeout` makes polling `Stalled`; later polls wait for that request instead of
 *   sending another.
 * - When the active client changes the frame is emptied, its `selectionGeneration` advances, and polling follows the
 *   new client; a snapshot sent before the change never reaches the new frame. With no active client the frame stays
 *   empty and nothing is polled.
 * - `refresh` asks a client for a snapshot, waiting for one already requested. For the client being polled it returns
 *   the status and frame once that snapshot is recorded; for any other client, or a paused one, it returns the snapshot
 *   and changes no frame, generation or history.
 * - `setPollInterval` takes effect immediately with a fresh poll; it fails with `InvalidPollInterval` unless the
 *   interval is positive and finite.
 * - `pause` stops polling and keeps the frame; `reset` also empties it. Either lasts until `resume`, or until another
 *   client becomes active.
 */
export class MetricsPoller extends Context.Service<
  MetricsPoller,
  {
    readonly observations: Stream.Stream<
      Projection.Projection<{ readonly polled: PolledMetrics; readonly interval: Duration.Duration }>
    >
    readonly changes: Stream.Stream<PolledMetrics>
    readonly current: Effect.Effect<PolledMetrics>
    readonly latest: Effect.Effect<ReadonlyArray<MetricView>>
    readonly pollInterval: Stream.Stream<Duration.Duration>
    readonly refresh: (id: ClientId) => Effect.Effect<Refreshed, ClientNotConnected | SessionRequestFailed>
    readonly setPollInterval: (
      interval: Duration.Duration,
    ) => Effect.Effect<void, InvalidPollInterval | SessionRequestFailed>
    readonly pause: Effect.Effect<void, SessionRequestFailed>
    readonly reset: Effect.Effect<void, SessionRequestFailed>
    readonly resume: Effect.Effect<void, SessionRequestFailed>
  }
>()("efftui/metrics/MetricsPoller") {
  static readonly layer = Layer.effect(
    MetricsPoller,
    Effect.gen(function* () {
      const clients = yield* DevToolsClients
      const requestTimeout = yield* MetricsRequestTimeout
      const initialInterval = yield* InitialPollInterval

      const polling = yield* FiberHandle.make()
      const transitions = yield* Semaphore.make(1)

      const state = yield* Projection.make<{ readonly interval: Duration.Duration; readonly polled: PolledMetrics }>({
        interval: initialInterval,
        polled: { status: idle, frame: emptyFrame(Option.none(), SelectionGeneration.make(0)) },
      })

      const getPolled = Projection.get(state).pipe(Effect.map(({ polled }) => polled))

      const polledChanges = Projection.changes(state).pipe(
        Stream.map(({ polled }) => polled),
        Stream.changes,
      )

      const intervalChanges = Projection.changes(state).pipe(
        Stream.map(({ interval }) => interval),
        Stream.changes,
      )

      const updatePolled = (f: (current: PolledMetrics) => PolledMetrics) =>
        Projection.update(state, (current) => ({ ...current, polled: f(current.polled) }))

      const setPolled = (next: PolledMetrics) => updatePolled(() => next)

      const modifyPolledSome = (f: (current: PolledMetrics) => readonly [boolean, Option.Option<PolledMetrics>]) =>
        Projection.modifySome(state, (current) => {
          const [result, next] = f(current.polled)

          return [result, Option.map(next, (polled) => ({ ...current, polled }))] as const
        })

      const record = (observed: ObservedSnapshot) =>
        updatePolled(({ frame }) => ({
          status: polledBy(observed.clientId),
          frame: observedFrame(frame, observed),
        }))

      const requestSnapshot = Effect.fnUntraced(function* (id: ClientId) {
        const { frame } = yield* getPolled
        const reply = yield* clients.requestMetrics(id).pipe(Effect.timeoutOption(requestTimeout))

        if (Option.isSome(reply)) {
          return
        }

        const stalled = yield* modifyPolledSome(stallIfUnchanged(frame))

        if (stalled) {
          yield* Effect.logWarning("Metrics request unanswered").pipe(Effect.annotateLogs({ clientId: id }))
        }
      })

      const poll = Effect.fnUntraced(
        function* (id: ClientId) {
          const snapshots = yield* clients.observeMetrics(id)

          const requests = intervalChanges.pipe(
            Stream.switchMap((every) => Stream.fromEffectSchedule(requestSnapshot(id), Schedule.spaced(every))),
            Stream.runDrain,
          )

          yield* Effect.all([Stream.runForEach(snapshots, record), requests], { concurrency: 2, discard: true })
        },
        Effect.scoped,
        Effect.catchTag("DevToolsClients.ClientNotConnected", () => Effect.void),
      )

      const startPolling = (id: ClientId) => FiberHandle.run(polling, poll(id)).pipe(Effect.asVoid)

      const follow = Effect.fnUntraced(function* (active: Option.Option<ClientId>) {
        const { frame } = yield* getPolled

        if (Equal.equals(active, frameClient(frame))) {
          return
        }

        yield* FiberHandle.clear(polling)
        yield* setPolled({
          status: Option.match(active, { onNone: () => idle, onSome: polledBy }),
          frame: emptyFrame(active, SelectionGeneration.make(frame.selectionGeneration + 1)),
        })
        yield* Option.match(active, { onNone: () => Effect.void, onSome: startPolling })
        yield* Effect.logDebug("Metrics poller follows the active client").pipe(
          Effect.annotateLogs({ clientId: Option.getOrNull(active) }),
        )
      }, Semaphore.withPermit(transitions))

      yield* clients.clients.pipe(
        Stream.map((view) => view.active),
        Stream.changes,
        Stream.runForEach(follow),
        Effect.forkScoped,
      )

      const refresh = Effect.fn("MetricsPoller.refresh")(function* (id: ClientId) {
        const start = yield* getPolled
        const generation = start.frame.selectionGeneration
        const observed = yield* clients.requestMetrics(id)

        if (!Option.contains(recordingClient(start.status), id)) {
          return Refreshed.Unrecorded({ snapshot: observed })
        }

        const settled = yield* polledChanges.pipe(
          Stream.filter(settlesRefresh(generation, observed)),
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
          Effect.orDie,
        )

        return records(generation, observed)(settled)
          ? Refreshed.Recorded({ polled: settled })
          : Refreshed.Unrecorded({ snapshot: observed })
      })

      const setPollInterval = Effect.fn("MetricsPoller.setPollInterval")(function* (every: Duration.Duration) {
        if (!Duration.isFinite(every) || !Duration.isPositive(every)) {
          return yield* InvalidPollInterval.make({ interval: every })
        }

        yield* Projection.update(state, (current) => ({ ...current, interval: every }))
      })

      const pause = FiberHandle.clear(polling).pipe(
        Effect.andThen(getPolled),
        Effect.flatMap(({ status, frame }) => setPolled({ status: pausedStatus(status), frame })),
        Semaphore.withPermit(transitions),
        Effect.withSpan("MetricsPoller.pause"),
      )

      const reset = FiberHandle.clear(polling).pipe(
        Effect.andThen(getPolled),
        Effect.flatMap(({ status, frame }) =>
          setPolled({
            status: pausedStatus(status),
            frame: emptyFrame(frameClient(frame), frame.selectionGeneration),
          }),
        ),
        Semaphore.withPermit(transitions),
        Effect.withSpan("MetricsPoller.reset"),
      )

      const resume = getPolled.pipe(
        Effect.flatMap(({ status }) =>
          PollingStatus.match(status, {
            Idle: () => Effect.void,
            Polling: () => Effect.void,
            Stalled: () => Effect.void,
            Paused: ({ clientId }) =>
              updatePolled((current) => ({ ...current, status: polledBy(clientId) })).pipe(
                Effect.andThen(startPolling(clientId)),
              ),
          }),
        ),
        Semaphore.withPermit(transitions),
        Effect.withSpan("MetricsPoller.resume"),
      )

      return MetricsPoller.of({
        observations: Projection.observations(state),
        changes: polledChanges,
        current: getPolled,
        latest: getPolled.pipe(Effect.map(({ frame }) => frameViews(frame))),
        pollInterval: intervalChanges,
        refresh,
        setPollInterval,
        pause,
        reset,
        resume,
      })
    }),
  )
}
