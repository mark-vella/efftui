import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"

import { debugControlLayer } from "@efftui/debug/control.ts"
import type { Consumer } from "@efftui/debugger/domain.ts"
import { DevToolsClients } from "@efftui/devtools/clients.ts"
import type { ClientId } from "@efftui/devtools/domain.ts"
import { InvalidPollInterval } from "@efftui/metrics/error.ts"
import { frameViews } from "@efftui/metrics/frame.ts"
import { MetricsPoller, Refreshed } from "@efftui/metrics/poller.ts"
import { ConsumerHeader } from "@efftui/server/Api.ts"
import { SessionExport } from "@efftui/session/SessionExport.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import type { PollingChange } from "@efftui/session/SessionWrites.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { SessionRequestFailed } from "@efftui/session/error.ts"
import { sharedTrees, SpanStore } from "@efftui/tracer/SpanStore.ts"

import * as RemoteSession from "./RemoteSession.ts"
import { remoteDebugAuthority } from "./debugger.ts"
import * as RemoteErrors from "./errors.ts"

const attributed = (consumer: Consumer) => ({ [ConsumerHeader]: consumer })

const unsupported = (operation: string) => Effect.die(RemoteErrors.RemoteUnsupported.make({ operation }))

const validInterval = (interval: Duration.Duration) =>
  Effect.succeed(interval).pipe(
    Effect.filterOrFail(
      (requestedInterval) =>
        Duration.isFinite(requestedInterval) && Duration.isGreaterThan(requestedInterval, Duration.zero),
      (refused) => InvalidPollInterval.make({ interval: refused }),
    ),
    Effect.map(Duration.toMillis),
  )

const remoteWrites = Layer.effect(
  SessionWrites,
  Effect.gen(function* () {
    const { client, timings, written: applied } = yield* RemoteSession.RemoteSession

    const write = (operation: string) =>
      RemoteSession.requested({ operation: `SessionWrites.${operation}`, timeout: timings.request })

    const startServer = Effect.fn("SessionWrites.startServer")(function* (consumer: Consumer) {
      const written = yield* client.writes
        .startServer({ headers: attributed(consumer) })
        .pipe(write("startServer"), Effect.catchTags({ IngestUnavailable: RemoteErrors.serverStartFailed }))

      yield* applied.ingest(written)

      return { result: RemoteSession.serverStatusOf(written.ingestStatus), revision: written.revision }
    })

    const stopServer = Effect.fn("SessionWrites.stopServer")(function* (consumer: Consumer) {
      const written = yield* client.writes.stopServer({ headers: attributed(consumer) }).pipe(write("stopServer"))

      yield* applied.ingest(written)

      return { result: RemoteSession.serverStatusOf(written.ingestStatus), revision: written.revision }
    })

    const setPolling = Effect.fn("SessionWrites.setPolling")(function* (consumer: Consumer, change: PollingChange) {
      const maybeIntervalMillis = yield* Option.match(change.interval, {
        onNone: () => Effect.succeed(Option.none<number>()),
        onSome: Function.flow(validInterval, Effect.asSome),
      })

      const written = yield* client.writes
        .setPolling({
          headers: attributed(consumer),
          payload: {
            ...Option.match(maybeIntervalMillis, {
              onNone: () => ({}),
              onSome: (millis) => ({ intervalMillis: millis }),
            }),
            ...Option.match(change.paused, { onNone: () => ({}), onSome: (paused) => ({ paused }) }),
          },
        })
        .pipe(write("setPolling"), Effect.catchTags({ InvalidPollInterval: RemoteErrors.invalidPollInterval }))

      yield* applied.polling(written)

      return {
        result: { status: written.status, interval: Duration.millis(written.intervalMillis) },
        revision: written.revision,
      }
    })

    const resetMetrics = Effect.fn("SessionWrites.resetMetrics")(function* (consumer: Consumer) {
      const written = yield* client.writes.resetMetrics({ headers: attributed(consumer) }).pipe(write("resetMetrics"))

      yield* applied.reset(written)

      return {
        result: { status: written.status, interval: Duration.millis(written.intervalMillis) },
        revision: written.revision,
      }
    })

    return SessionWrites.of({
      current: client.session.session({ query: {} }).pipe(
        write("current"),
        Effect.map((view) => view.writes),
      ),
      selectClient: Effect.fn("SessionWrites.selectClient")(function* (consumer: Consumer, id: ClientId) {
        const written = yield* client.writes
          .selectClient({ headers: attributed(consumer), payload: { clientId: id } })
          .pipe(write("selectClient"), Effect.catchTags({ ClientNotConnected: RemoteErrors.clientNotConnected }))

        yield* applied.active(written)

        return { result: { previous: written.previous, active: written.active }, revision: written.revision }
      }),
      setPolling,
      resetMetrics,
      startServer,
      stopServer,
      toggleServer: Effect.fn("SessionWrites.toggleServer")(function* (consumer: Consumer) {
        const written = yield* client.writes
          .toggleServer({ headers: attributed(consumer) })
          .pipe(write("toggleServer"), Effect.catchTags({ IngestUnavailable: RemoteErrors.serverStartFailed }))

        yield* applied.ingest(written)

        return { result: RemoteSession.serverStatusOf(written.ingestStatus), revision: written.revision }
      }),
      exportSession: Effect.fn("SessionWrites.exportSession")((consumer: Consumer) =>
        client.writes.exportSession({ headers: attributed(consumer) }).pipe(
          write("exportSession"),
          Effect.catchTags({ SessionExportFailed: RemoteErrors.sessionExportFailed }),
          Effect.map((written) => ({
            result: { file: written.file, spans: written.spans, metrics: written.metrics },
            revision: written.revision,
          })),
        ),
      ),
    })
  }),
)

const remoteClients = Layer.effect(
  DevToolsClients,
  Effect.gen(function* () {
    const session = yield* RemoteSession.RemoteSession
    const writes = yield* SessionWrites

    return DevToolsClients.of({
      observations: { status: session.observations.ingest, clients: session.observations.clients },
      status: SubscriptionRef.changes(session.ingest),
      clients: SubscriptionRef.changes(session.clients),
      reports: Stream.never,
      departures: Stream.never,
      start: Effect.fn("DevToolsClients.start")(() => writes.startServer(tuiConsumer).pipe(Effect.asVoid)),
      stop: writes.stopServer(tuiConsumer).pipe(Effect.asVoid),
      toggle: Effect.fn("DevToolsClients.toggle")(() => writes.toggleServer(tuiConsumer).pipe(Effect.asVoid)),
      select: Effect.fn("DevToolsClients.select")((id) =>
        writes.selectClient(tuiConsumer, id).pipe(Effect.map((written) => written.result.previous)),
      ),
      requestMetrics: Effect.fn("DevToolsClients.requestMetrics")(() => unsupported("DevToolsClients.requestMetrics")),
      observeMetrics: Effect.fn("DevToolsClients.observeMetrics")(() => unsupported("DevToolsClients.observeMetrics")),
    })
  }),
)

const remoteSpans = Layer.effect(
  SpanStore,
  Effect.gen(function* () {
    const session = yield* RemoteSession.RemoteSession
    const changes = SubscriptionRef.changes(session.tree)
    const trees = yield* sharedTrees(changes)

    return SpanStore.of({
      tree: SubscriptionRef.get(session.tree),
      changes,
      trees,
      ingest: Effect.fn("SpanStore.ingest")(() => unsupported("SpanStore.ingest")),
      reset: session.client.spans
        .reset({ headers: attributed(tuiConsumer) })
        .pipe(
          RemoteSession.requested({ operation: "SpanStore.reset", timeout: session.timings.request }),
          Effect.andThen(session.syncSpans),
        ),
    })
  }),
)

const remotePoller = Layer.effect(
  MetricsPoller,
  Effect.gen(function* () {
    const session = yield* RemoteSession.RemoteSession
    const writes = yield* SessionWrites
    const { client, timings } = session

    const paused = (value: boolean) =>
      client.writes.setPolling({ headers: attributed(tuiConsumer), payload: { paused: value } }).pipe(
        RemoteSession.requested({
          operation: value ? "MetricsPoller.pause" : "MetricsPoller.resume",
          timeout: timings.request,
        }),
        Effect.catchTags({ InvalidPollInterval: Effect.die }),
        Effect.flatMap(session.written.polling),
      )

    return MetricsPoller.of({
      observations: session.observations.poller,
      changes: SubscriptionRef.changes(session.polled),
      current: SubscriptionRef.get(session.polled),
      latest: SubscriptionRef.get(session.polled).pipe(Effect.map((polled) => frameViews(polled.frame))),
      pollInterval: SubscriptionRef.changes(session.interval),
      refresh: Effect.fn("MetricsPoller.refresh")(function* (id: ClientId) {
        const refreshed = yield* client.metrics
          .refresh({ payload: { clientId: id }, query: { detail: "complete" } })
          .pipe(
            RemoteSession.requested({ operation: "MetricsPoller.refresh", timeout: timings.request }),
            Effect.catchTags({ ClientNotConnected: RemoteErrors.clientNotConnected }),
          )

        return yield* Match.valueTags(refreshed, {
          Recorded: (recorded) =>
            Effect.succeed(Refreshed.Recorded({ polled: { status: recorded.status, frame: recorded.frame } })),
          Unrecorded: (unrecorded) =>
            unrecorded.snapshot === undefined
              ? SessionRequestFailed.make({ operation: "MetricsPoller.refresh", reason: "InvalidResponse" })
              : Effect.succeed(Refreshed.Unrecorded({ snapshot: unrecorded.snapshot })),
          Stalled: () => SessionRequestFailed.make({ operation: "MetricsPoller.refresh", reason: "InvalidResponse" }),
        })
      }),
      setPollInterval: Effect.fn("MetricsPoller.setPollInterval")((interval) =>
        writes.setPolling(tuiConsumer, { interval: Option.some(interval), paused: Option.none() }).pipe(Effect.asVoid),
      ),
      pause: paused(true),
      resume: paused(false),
      reset: writes.resetMetrics(tuiConsumer).pipe(Effect.asVoid),
    })
  }),
)

const remoteExport = Layer.effect(
  SessionExport,
  SessionWrites.useSync((writes) =>
    SessionExport.of({ write: writes.exportSession(tuiConsumer).pipe(Effect.map((written) => written.result)) }),
  ),
)

/**
 * The collection services the views read, for the session at `endpoint`: every read comes from the session's event
 * stream and span tree, every write goes through its routes attributed to the consumer that makes it (`tui:efftui` for
 * the poller, clients and span store), and the TUI's `DebugControl` holds its lease there. The session's raw telemetry
 * stays in the session: `reports` and `departures` never emit, and `ingest`, `requestMetrics` and `observeMetrics` die.
 * Requests go through the `HttpClient` the caller provides, to the endpoint `relocate` last found, `endpoint` at first.
 */
export const remoteServices = (options: RemoteSession.RemoteSessionOptions) =>
  Layer.mergeAll(remoteClients, remoteSpans, remotePoller, remoteExport, debugControlLayer).pipe(
    Layer.provideMerge(Layer.merge(remoteWrites, remoteDebugAuthority)),
    Layer.provideMerge(RemoteSession.remoteSessionLayer(options)),
  )
