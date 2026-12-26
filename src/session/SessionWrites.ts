import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Semaphore from "effect/Semaphore"
import * as Stream from "effect/Stream"

import { DevToolsClients, ServerPort } from "@efftui/devtools/clients.ts"
import { ServerStatus } from "@efftui/devtools/domain.ts"
import type { ClientId } from "@efftui/devtools/domain.ts"
import { ClientNotConnected } from "@efftui/devtools/error.ts"
import type { ServerStartFailed } from "@efftui/devtools/error.ts"
import type { InvalidPollInterval } from "@efftui/metrics/error.ts"
import { frameClient } from "@efftui/metrics/frame.ts"
import { MetricsPoller } from "@efftui/metrics/poller.ts"
import type { PollingStatus } from "@efftui/metrics/polling.ts"

import { SessionExport } from "./SessionExport.ts"
import type { ExportedSession } from "./SessionExport.ts"
import { consumerLabel } from "./consumer.ts"
import type { Consumer } from "./consumer.ts"
import type { SessionExportFailed, SessionRequestFailed } from "./error.ts"
import * as Writes from "./writes.ts"

export type Written<A> = { readonly result: A; readonly revision: Writes.SessionRevision }

export type ActiveClient = { readonly previous: Option.Option<ClientId>; readonly active: ClientId }

export type Polling = { readonly status: PollingStatus; readonly interval: Duration.Duration }

export type PollingChange = {
  readonly interval: Option.Option<Duration.Duration>
  readonly paused: Option.Option<boolean>
}

type SelectionAdmission = Data.TaggedEnum<{ Pending: {}; Admitted: {}; Cancelled: {} }>

const SelectionAdmission = Data.taggedEnum<SelectionAdmission>()

type SelectionSettlement = Data.TaggedEnum<{ Followed: {}; Departed: {} }>

const SelectionSettlement = Data.taggedEnum<SelectionSettlement>()

type WriteDetails = Readonly<Record<string, string | number | boolean | null>>

const isRunning = (status: ServerStatus) =>
  ServerStatus.$is("Starting")(status) || ServerStatus.$is("Listening")(status)

const currentOf = <A>(changes: Stream.Stream<A>) =>
  changes.pipe(Stream.runHead, Effect.flatMap(Effect.fromOption), Effect.orDie)

/**
 * The one owner of the session's shared state for every consumer: the active client, the poll interval and paused
 * state, the metrics reset, the DevTools server, and the export. The last write wins. Writes apply one at a time, each
 * advances the session's revision, is attributed to the consumer that made it, and is logged with its label.
 * Refusal before admission leaves the revision unchanged. An admitted selection retains its revision if the selected
 * client departs before metrics follow it, and fails with `ClientNotConnected`; there is no rollback.
 *
 * - `selectClient` succeeds once metrics follow the new client, which empties their frame for every consumer.
 *   Caller cancellation stops waiting; the admitted transition keeps write ordering until it settles or the service closes.
 * - `startServer` binds the configured DevTools port and no other.
 */
export class SessionWrites extends Context.Service<
  SessionWrites,
  {
    readonly current: Effect.Effect<Writes.WritesState, SessionRequestFailed>
    readonly selectClient: (
      consumer: Consumer,
      id: ClientId,
    ) => Effect.Effect<Written<ActiveClient>, ClientNotConnected | SessionRequestFailed>
    readonly setPolling: (
      consumer: Consumer,
      change: PollingChange,
    ) => Effect.Effect<Written<Polling>, InvalidPollInterval | SessionRequestFailed>
    readonly resetMetrics: (consumer: Consumer) => Effect.Effect<Written<Polling>, SessionRequestFailed>
    readonly startServer: (
      consumer: Consumer,
    ) => Effect.Effect<Written<ServerStatus>, ServerStartFailed | SessionRequestFailed>
    readonly stopServer: (consumer: Consumer) => Effect.Effect<Written<ServerStatus>, SessionRequestFailed>
    readonly toggleServer: (
      consumer: Consumer,
    ) => Effect.Effect<Written<ServerStatus>, ServerStartFailed | SessionRequestFailed>
    readonly exportSession: (
      consumer: Consumer,
    ) => Effect.Effect<Written<ExportedSession>, SessionExportFailed | SessionRequestFailed>
  }
>()("@markvella/efftui/session/SessionWrites") {}

export const sessionWritesLayer = Layer.effect(
  SessionWrites,
  Effect.gen(function* () {
    const clients = yield* DevToolsClients
    const poller = yield* MetricsPoller
    const exporter = yield* SessionExport
    const port = yield* ServerPort
    const lifetime = yield* Effect.scope

    const state = yield* Ref.make<Writes.WritesState>({ revision: Writes.SessionRevision.make(0), last: Option.none() })
    const permit = yield* Semaphore.make(1)

    const commit = Effect.fnUntraced(function* (consumer: Consumer, write: Writes.SharedWrite, details: WriteDetails) {
      const at = yield* DateTime.now

      const { revision } = yield* Ref.updateAndGet(state, (current) => {
        const next = Writes.SessionRevision.make(current.revision + 1)

        return { revision: next, last: Option.some({ revision: next, consumer, write, at }) }
      })

      yield* Effect.logInfo("Shared write").pipe(
        Effect.annotateLogs({
          "session.write": write,
          "session.consumer": consumerLabel(consumer),
          "session.revision": revision,
          ...details,
        }),
      )

      return revision
    })

    const serialized =
      (consumer: Consumer, write: Writes.SharedWrite) =>
      <A, E>(effect: Effect.Effect<A, E>) =>
        effect.pipe(
          Effect.tapError((error) =>
            Effect.logWarning("Shared write failed", error).pipe(
              Effect.annotateLogs({ "session.write": write, "session.consumer": consumerLabel(consumer) }),
            ),
          ),
          Semaphore.withPermit(permit),
        )

    const polling = Effect.all(
      { polled: poller.current, interval: currentOf(poller.pollInterval) },
      { concurrency: 1 },
    ).pipe(Effect.map((current): Polling => ({ status: current.polled.status, interval: current.interval })))

    const serverStatus = currentOf(clients.status)

    const followed = (id: ClientId) =>
      Effect.raceFirst(
        poller.changes.pipe(
          Stream.filter((polled) => Option.contains(frameClient(polled.frame), id)),
          Stream.runHead,
          Effect.as(SelectionSettlement.Followed()),
        ),
        clients.clients.pipe(
          Stream.filter((view) => !Option.contains(view.active, id)),
          Stream.runHead,
          Effect.as(SelectionSettlement.Departed()),
        ),
      )

    const selectClient = Effect.fn("SessionWrites.selectClient")(function* (consumer: Consumer, id: ClientId) {
      const admission = yield* Ref.make<SelectionAdmission>(SelectionAdmission.Pending())

      const transition = Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const admitted = yield* Ref.modify(admission, (admissionState) =>
            SelectionAdmission.$is("Pending")(admissionState)
              ? [true, SelectionAdmission.Admitted()]
              : [false, admissionState],
          )

          if (!admitted) {
            return yield* restore(Effect.interrupt)
          }

          const maybePrevious = yield* clients.select(id).pipe(
            Effect.tapError((error) =>
              Effect.logWarning("Shared write failed", error).pipe(
                Effect.annotateLogs({
                  "session.write": "SelectClient",
                  "session.consumer": consumerLabel(consumer),
                }),
              ),
            ),
          )

          const revision = yield* commit(consumer, "SelectClient", {
            clientId: id,
            previousClientId: Option.getOrNull(maybePrevious),
          })

          const settlement = yield* restore(followed(id))

          return yield* SelectionSettlement.$match(settlement, {
            Followed: () => Effect.succeed({ result: { previous: maybePrevious, active: id }, revision }),
            Departed: () =>
              Effect.logWarning("Client selection was applied, but the client left before metrics followed it").pipe(
                Effect.annotateLogs({
                  "session.write": "SelectClient",
                  "session.consumer": consumerLabel(consumer),
                  "session.revision": revision,
                  clientId: id,
                  outcome: "Departed",
                }),
                Effect.andThen(ClientNotConnected.make({ clientId: id })),
              ),
          })
        }),
      ).pipe(Semaphore.withPermit(permit))

      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const running = yield* transition.pipe(Effect.exit, Effect.forkIn(lifetime, { startImmediately: true }))

          return yield* restore(Fiber.join(running).pipe(Effect.flatten)).pipe(
            Effect.onInterrupt(() =>
              Ref.modify(admission, (admissionState) =>
                SelectionAdmission.$is("Pending")(admissionState)
                  ? [true, SelectionAdmission.Cancelled()]
                  : [false, admissionState],
              ).pipe(Effect.flatMap((cancelled) => (cancelled ? Fiber.interrupt(running) : Effect.void))),
            ),
          )
        }),
      )
    })

    const setPolling = Effect.fn("SessionWrites.setPolling")(
      function* (consumer: Consumer, change: PollingChange) {
        yield* Option.match(change.interval, { onNone: () => Effect.void, onSome: poller.setPollInterval })
        yield* Option.match(change.paused, {
          onNone: () => Effect.void,
          onSome: (paused) => (paused ? poller.pause : poller.resume),
        })

        const result = yield* polling

        return yield* commit(consumer, "SetPolling", {
          intervalMillis: Duration.toMillis(result.interval),
          paused: Option.getOrNull(change.paused),
        }).pipe(Effect.map((revision) => ({ result, revision })))
      },
      Effect.uninterruptible,
      (effect, consumer) => effect.pipe(serialized(consumer, "SetPolling")),
    )

    const resetMetrics = Effect.fn("SessionWrites.resetMetrics")(
      function* (consumer: Consumer) {
        yield* poller.reset

        const result = yield* polling

        return yield* commit(consumer, "ResetMetrics", {}).pipe(Effect.map((revision) => ({ result, revision })))
      },
      Effect.uninterruptible,
      (effect, consumer) => effect.pipe(serialized(consumer, "ResetMetrics")),
    )

    const server = Effect.fnUntraced(function* <E>(consumer: Consumer, apply: Effect.Effect<void, E>) {
      yield* apply.pipe(Effect.annotateLogs({ "session.consumer": consumerLabel(consumer) }))

      const result = yield* serverStatus
      const write = isRunning(result) ? "StartServer" : "StopServer"

      return yield* commit(consumer, write, { port }).pipe(Effect.map((revision) => ({ result, revision })))
    }, Effect.uninterruptible)

    const startServer = Effect.fn("SessionWrites.startServer")((consumer: Consumer) =>
      server(consumer, clients.start(port)).pipe(serialized(consumer, "StartServer")),
    )

    const stopServer = Effect.fn("SessionWrites.stopServer")((consumer: Consumer) =>
      server(consumer, clients.stop).pipe(serialized(consumer, "StopServer")),
    )

    const toggleServer = Effect.fn("SessionWrites.toggleServer")((consumer: Consumer) =>
      server(consumer, clients.toggle(port)).pipe(serialized(consumer, "StartServer")),
    )

    const exportSession = Effect.fn("SessionWrites.exportSession")(
      function* (consumer: Consumer) {
        const result = yield* exporter.write

        return yield* commit(consumer, "ExportSession", {
          file: result.file,
          spans: result.spans,
          metrics: result.metrics,
        }).pipe(Effect.map((revision) => ({ result, revision })))
      },
      Effect.uninterruptible,
      (effect, consumer) => effect.pipe(serialized(consumer, "ExportSession")),
    )

    return SessionWrites.of({
      current: Ref.get(state),
      selectClient,
      setPolling,
      resetMetrics,
      startServer,
      stopServer,
      toggleServer,
      exportSession,
    })
  }),
)
