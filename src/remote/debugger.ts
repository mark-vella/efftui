import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as SubscriptionRef from "effect/SubscriptionRef"

import { DebugAuthority, LeaseHeld, LeaseNotHeld, OutcomeUnknown } from "@efftui/debugger/DebugAuthority.ts"
import type { DebuggerCommand, LeaseToken } from "@efftui/debugger/DebugAuthority.ts"
import { ConsumerHeader } from "@efftui/server/Api.ts"
import { LeaseHeader } from "@efftui/server/DebuggerApi.ts"
import { isSessionNotAdopted, isSessionRequestFailed } from "@efftui/session/error.ts"
import type { SessionRequestFailed } from "@efftui/session/error.ts"

import { RemoteSession, requested } from "./RemoteSession.ts"
import {
  debuggerAlreadyAttached,
  fiberNotFound,
  inspectorError,
  instrumentationConflict,
  instrumentationFailed,
} from "./errors.ts"

const leaseHeaders = (lease: Option.Option<LeaseToken>) =>
  Option.match(lease, { onNone: () => ({}), onSome: (token) => ({ [LeaseHeader]: token }) })

/**
 * `DebugAuthority` for a session in another process, over the authority's routes. Its status and changes come from the
 * event stream; a session the stream reconnects to reports its current status with the change `Started`. A lease it
 * acquires or attaches with becomes the lease the event stream carries, so the session binds it to the stream. Lease
 * activity and stream binding are the session's to count, so `leaseActivity` and `bindStream` do nothing here. A
 * debugger verb the session does not answer within `RemoteTimings.command` fails with `OutcomeUnknown`.
 */
export const remoteDebugAuthority = Layer.effect(
  DebugAuthority,
  Effect.gen(function* () {
    const session = yield* RemoteSession
    const { client, timings } = session
    const debuggerClient = client.debugger

    const read = (operation: string) => requested(`DebugAuthority.${operation}`, timings.request)

    const held = (token: LeaseToken) =>
      SubscriptionRef.updateSome(session.lease, (current) =>
        Option.contains(current, token) ? Option.none() : Option.some(Option.some(token)),
      )

    const command =
      (name: DebuggerCommand) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.timeoutOrElse({
            duration: timings.command,
            orElse: () => Effect.fail(OutcomeUnknown.make({ command: name, timeout: timings.command })),
          }),
          requested(`DebugAuthority.${name}`, timings.command),
          Effect.catchIf(
            isSessionRequestFailed,
            (failure): Effect.Effect<never, SessionRequestFailed | OutcomeUnknown> =>
              failure.reason === "Refused" || isSessionNotAdopted(failure.reason)
                ? Effect.fail(failure)
                : Effect.fail(OutcomeUnknown.make({ command: name, timeout: timings.command })),
          ),
        )

    const withoutLease: Effect.Effect<never, LeaseHeld | LeaseNotHeld> = SubscriptionRef.get(session.debugger).pipe(
      Effect.flatMap(({ status }) =>
        Option.match(status.controller, {
          onNone: (): Effect.Effect<never, LeaseHeld | LeaseNotHeld> =>
            Effect.fail(LeaseNotHeld.make({ lease: Option.none() })),
          onSome: ({ consumer, lastSeen }): Effect.Effect<never, LeaseHeld | LeaseNotHeld> =>
            Effect.fail(LeaseHeld.make({ holder: consumer, lastSeen, lease: Option.none() })),
        }),
      ),
    )

    const capturedErrors = {
      InspectorError: (error: Parameters<typeof inspectorError>[0]) => Effect.fail(inspectorError(error)),
      InstrumentationFailed: (error: Parameters<typeof instrumentationFailed>[0]) =>
        Effect.fail(instrumentationFailed(error)),
    }

    return DebugAuthority.of({
      observations: session.observations.debugger,
      status: SubscriptionRef.get(session.debugger).pipe(Effect.map(({ status }) => status)),
      changes: SubscriptionRef.changes(session.debugger),
      acquire: Effect.fn("DebugAuthority.acquire")(function* (consumer) {
        const { leaseToken, leaseGeneration, authorityId } = yield* debuggerClient
          .acquire({ payload: { consumer } })
          .pipe(read("acquire"))

        yield* held(leaseToken)

        return { lease: leaseToken, leaseGeneration, authorityId }
      }),
      leaseActivity: () => Effect.void,
      bindStream: () => Effect.void,
      renew: Effect.fn("DebugAuthority.renew")((lease) =>
        Option.match(lease, {
          onNone: () => withoutLease,
          onSome: (token) => debuggerClient.renew({ headers: { [LeaseHeader]: token } }).pipe(read("renew")),
        }),
      ),
      release: Effect.fn("DebugAuthority.release")((lease) =>
        Option.match(lease, {
          onNone: () => withoutLease,
          onSome: (token) => debuggerClient.release({ headers: { [LeaseHeader]: token } }).pipe(read("release")),
        }),
      ),
      attach: Effect.fn("DebugAuthority.attach")(function* ({ consumer, lease, url }) {
        const attached = yield* debuggerClient
          .attach({ headers: leaseHeaders(lease), payload: { url: url.href, consumer } })
          .pipe(
            requested("DebugAuthority.attach", timings.command),
            Effect.catchTags({
              ...capturedErrors,
              InstrumentationConflict: (error) => Effect.fail(instrumentationConflict(error)),
              DebuggerAlreadyAttached: () => Effect.fail(debuggerAlreadyAttached()),
              ConsumerRequired: Effect.die,
              InvalidInspectorUrl: Effect.die,
              LeaseNotHeld: Effect.die,
            }),
          )

        yield* held(attached.leaseToken)

        return {
          lease: attached.leaseToken,
          leaseGeneration: attached.leaseGeneration,
          authorityId: attached.authorityId,
          attachmentGeneration: attached.attachmentGeneration,
          dialect: attached.dialect,
          foundPauseOnDefects: attached.foundPauseOnDefects,
        }
      }),
      detach: Effect.fn("DebugAuthority.detach")(function* (lease) {
        yield* debuggerClient.detach({ headers: leaseHeaders(lease) }).pipe(read("detach"))
      }),
      pause: Effect.fn("DebugAuthority.pause")(function* ({ lease, attachmentGeneration }) {
        yield* debuggerClient
          .pause({ headers: leaseHeaders(lease), payload: { attachmentGeneration } })
          .pipe(command("pause"), Effect.catchTag("InspectorError", capturedErrors.InspectorError))
      }),
      resume: Effect.fn("DebugAuthority.resume")(function* ({ lease, attachmentGeneration }) {
        yield* debuggerClient
          .resume({ headers: leaseHeaders(lease), payload: { attachmentGeneration } })
          .pipe(command("resume"), Effect.catchTag("InspectorError", capturedErrors.InspectorError))
      }),
      interrupt: Effect.fn("DebugAuthority.interrupt")(function* ({
        lease,
        attachmentGeneration,
        pauseGeneration,
        fiberId,
      }) {
        yield* debuggerClient
          .interrupt({
            headers: leaseHeaders(lease),
            params: { fiberId },
            payload: { attachmentGeneration, pauseGeneration },
          })
          .pipe(
            command("interrupt"),
            Effect.catchTags({ ...capturedErrors, FiberNotFound: (error) => Effect.fail(fiberNotFound(error)) }),
          )
      }),
      setPauseOnDefects: Effect.fn("DebugAuthority.setPauseOnDefects")(function* ({
        lease,
        attachmentGeneration,
        enabled,
      }) {
        yield* debuggerClient
          .pauseOnDefects({ headers: leaseHeaders(lease), payload: { enabled, attachmentGeneration } })
          .pipe(command("setPauseOnDefects"), Effect.catchTags(capturedErrors))
      }),
      setAgentControl: Effect.fn("DebugAuthority.setAgentControl")(function* ({ enabled, by }) {
        yield* debuggerClient
          .agentControl({ headers: { [ConsumerHeader]: by }, payload: { enabled } })
          .pipe(read("setAgentControl"), Effect.catchTag("AgentControlReserved", Effect.die))
      }),
      context: Effect.fn("DebugAuthority.context")(function* (lease) {
        const view = yield* debuggerClient
          .context({ headers: leaseHeaders(lease), query: { detail: "complete" } })
          .pipe(read("context"), Effect.catchTags(capturedErrors))

        return {
          attachmentGeneration: view.attachmentGeneration,
          pauseGeneration: view.pauseGeneration,
          value: view.variables,
        }
      }),
      spanStack: Effect.fn("DebugAuthority.spanStack")(function* (lease) {
        const view = yield* debuggerClient
          .spanStack({ headers: leaseHeaders(lease), query: { detail: "complete" } })
          .pipe(read("spanStack"), Effect.catchTags(capturedErrors))

        return {
          attachmentGeneration: view.attachmentGeneration,
          pauseGeneration: view.pauseGeneration,
          value: view.frames,
        }
      }),
      fibers: Effect.fn("DebugAuthority.fibers")(function* (lease) {
        const view = yield* debuggerClient
          .fibers({ headers: leaseHeaders(lease), query: { detail: "complete" } })
          .pipe(read("fibers"), Effect.catchTags(capturedErrors))

        return {
          attachmentGeneration: view.attachmentGeneration,
          pauseGeneration: view.pauseGeneration,
          value: view.fibers,
        }
      }),
      reveal: Effect.fn("DebugAuthority.reveal")(function* (lease) {
        const view = yield* debuggerClient
          .reveal({ headers: leaseHeaders(lease), query: { detail: "complete" } })
          .pipe(read("reveal"), Effect.catchTags(capturedErrors))

        return {
          attachmentGeneration: view.attachmentGeneration,
          pauseGeneration: view.pauseGeneration,
          value: { location: view.location, values: view.values },
        }
      }),
      children: Effect.fn("DebugAuthority.children")(function* ({ lease, pauseGeneration, objectId }) {
        const view = yield* debuggerClient
          .object({
            headers: leaseHeaders(lease),
            params: { objectId },
            query: { pauseGeneration, detail: "complete" },
          })
          .pipe(read("children"), Effect.catchTag("InspectorError", capturedErrors.InspectorError))

        return view.variables
      }),
    })
  }),
)
