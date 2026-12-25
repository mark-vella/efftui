import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as SubscriptionRef from "effect/SubscriptionRef"

import * as DebugAuthority from "@efftui/debugger/DebugAuthority.ts"
import { ConsumerHeader } from "@efftui/server/Api.ts"
import { LeaseHeader } from "@efftui/server/DebuggerApi.ts"
import * as SessionError from "@efftui/session/error.ts"

import { RemoteSession, requested } from "./RemoteSession.ts"
import * as RemoteErrors from "./errors.ts"

const leaseHeaders = (maybeLease: Option.Option<DebugAuthority.LeaseToken>) =>
  Option.match(maybeLease, { onNone: () => ({}), onSome: (token) => ({ [LeaseHeader]: token }) })

/**
 * `DebugAuthority` for a session in another process, over the authority's routes. Its status and changes come from the
 * event stream; a session the stream reconnects to reports its current status with the change `Started`. A lease it
 * acquires or attaches with becomes the lease the event stream carries, so the session binds it to the stream. Lease
 * activity and stream binding are the session's to count, so `leaseActivity` and `bindStream` do nothing here. A
 * debugger verb the session does not answer within `RemoteTimings.command` fails with `OutcomeUnknown`.
 */
export const remoteDebugAuthority = Layer.effect(
  DebugAuthority.DebugAuthority,
  Effect.gen(function* () {
    const session = yield* RemoteSession
    const { client, timings } = session
    const debuggerClient = client.debugger

    const read = (operation: string) =>
      requested({ operation: `DebugAuthority.${operation}`, timeout: timings.request })

    const held = (token: DebugAuthority.LeaseToken) =>
      SubscriptionRef.updateSome(session.lease, (maybeCurrent) =>
        Option.contains(maybeCurrent, token) ? Option.none() : Option.some(Option.some(token)),
      )

    const command =
      (name: DebugAuthority.DebuggerCommand) =>
      <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(
          Effect.timeoutOrElse({
            duration: timings.command,
            orElse: () => DebugAuthority.OutcomeUnknown.make({ command: name, timeout: timings.command }),
          }),
          requested({ operation: `DebugAuthority.${name}`, timeout: timings.command }),
          Effect.catchIf(
            SessionError.isSessionRequestFailed,
            (failure): Effect.Effect<never, SessionError.SessionRequestFailed | DebugAuthority.OutcomeUnknown> =>
              failure.reason === "Refused" || SessionError.isSessionNotAdopted(failure.reason)
                ? failure
                : DebugAuthority.OutcomeUnknown.make({ command: name, timeout: timings.command }),
          ),
        )

    const withoutLease: Effect.Effect<never, DebugAuthority.LeaseHeld | DebugAuthority.LeaseNotHeld> =
      SubscriptionRef.get(session.debugger).pipe(
        Effect.map((update) =>
          Option.match(update.status.controller, {
            onNone: () => DebugAuthority.LeaseNotHeld.make({ lease: Option.none() }),
            onSome: (controller) =>
              DebugAuthority.LeaseHeld.make({
                holder: controller.consumer,
                lastSeen: controller.lastSeen,
                lease: Option.none(),
              }),
          }),
        ),
        Effect.flip,
      )

    const capturedErrors = {
      InspectorError: RemoteErrors.inspectorError,
      InstrumentationFailed: RemoteErrors.instrumentationFailed,
    }

    return DebugAuthority.DebugAuthority.of({
      observations: session.observations.debugger,
      status: SubscriptionRef.get(session.debugger).pipe(Effect.map((update) => update.status)),
      changes: SubscriptionRef.changes(session.debugger),
      acquire: Effect.fn("DebugAuthority.acquire")(function* (consumer) {
        const {
          leaseToken,
          leaseGeneration: maybeLeaseGeneration,
          authorityId: maybeAuthorityId,
        } = yield* debuggerClient.acquire({ payload: { consumer } }).pipe(read("acquire"))

        yield* held(leaseToken)

        return { lease: leaseToken, leaseGeneration: maybeLeaseGeneration, authorityId: maybeAuthorityId }
      }),
      leaseActivity: Effect.fn("DebugAuthority.leaseActivity")(() => Effect.void),
      bindStream: Effect.fn("DebugAuthority.bindStream")(() => Effect.void),
      renew: Effect.fn("DebugAuthority.renew")((maybeLease) =>
        Option.match(maybeLease, {
          onNone: () => withoutLease,
          onSome: (token) => debuggerClient.renew({ headers: { [LeaseHeader]: token } }).pipe(read("renew")),
        }),
      ),
      release: Effect.fn("DebugAuthority.release")((maybeLease) =>
        Option.match(maybeLease, {
          onNone: () => withoutLease,
          onSome: (token) => debuggerClient.release({ headers: { [LeaseHeader]: token } }).pipe(read("release")),
        }),
      ),
      attach: Effect.fn("DebugAuthority.attach")(function* (request) {
        const attached = yield* debuggerClient
          .attach({
            headers: leaseHeaders(request.lease),
            payload: { url: request.url.href, consumer: request.consumer },
          })
          .pipe(
            requested({ operation: "DebugAuthority.attach", timeout: timings.command }),
            Effect.catchTags({
              ...capturedErrors,
              InstrumentationConflict: RemoteErrors.instrumentationConflict,
              DebuggerAlreadyAttached: RemoteErrors.debuggerAlreadyAttached,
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
      detach: Effect.fn("DebugAuthority.detach")((maybeLease) =>
        debuggerClient.detach({ headers: leaseHeaders(maybeLease) }).pipe(read("detach")),
      ),
      pause: Effect.fn("DebugAuthority.pause")((request) =>
        debuggerClient
          .pause({
            headers: leaseHeaders(request.lease),
            payload: { attachmentGeneration: request.attachmentGeneration },
          })
          .pipe(command("pause"), Effect.catchTags({ InspectorError: capturedErrors.InspectorError })),
      ),
      resume: Effect.fn("DebugAuthority.resume")((request) =>
        debuggerClient
          .resume({
            headers: leaseHeaders(request.lease),
            payload: { attachmentGeneration: request.attachmentGeneration },
          })
          .pipe(command("resume"), Effect.catchTags({ InspectorError: capturedErrors.InspectorError })),
      ),
      interrupt: Effect.fn("DebugAuthority.interrupt")((request) =>
        debuggerClient
          .interrupt({
            headers: leaseHeaders(request.lease),
            params: { fiberId: request.fiberId },
            payload: { attachmentGeneration: request.attachmentGeneration, pauseGeneration: request.pauseGeneration },
          })
          .pipe(
            command("interrupt"),
            Effect.catchTags({ ...capturedErrors, FiberNotFound: RemoteErrors.fiberNotFound }),
          ),
      ),
      setPauseOnDefects: Effect.fn("DebugAuthority.setPauseOnDefects")((request) =>
        debuggerClient
          .pauseOnDefects({
            headers: leaseHeaders(request.lease),
            payload: { enabled: request.enabled, attachmentGeneration: request.attachmentGeneration },
          })
          .pipe(command("setPauseOnDefects"), Effect.catchTags(capturedErrors)),
      ),
      setAgentControl: Effect.fn("DebugAuthority.setAgentControl")((change) =>
        debuggerClient
          .agentControl({ headers: { [ConsumerHeader]: change.by }, payload: { enabled: change.enabled } })
          .pipe(read("setAgentControl"), Effect.catchTags({ AgentControlReserved: Effect.die })),
      ),
      context: Effect.fn("DebugAuthority.context")((maybeLease) =>
        debuggerClient.context({ headers: leaseHeaders(maybeLease), query: { detail: "complete" } }).pipe(
          read("context"),
          Effect.catchTags(capturedErrors),
          Effect.map((view) => ({
            attachmentGeneration: view.attachmentGeneration,
            pauseGeneration: view.pauseGeneration,
            value: view.variables,
          })),
        ),
      ),
      spanStack: Effect.fn("DebugAuthority.spanStack")((maybeLease) =>
        debuggerClient.spanStack({ headers: leaseHeaders(maybeLease), query: { detail: "complete" } }).pipe(
          read("spanStack"),
          Effect.catchTags(capturedErrors),
          Effect.map((view) => ({
            attachmentGeneration: view.attachmentGeneration,
            pauseGeneration: view.pauseGeneration,
            value: view.frames,
          })),
        ),
      ),
      fibers: Effect.fn("DebugAuthority.fibers")((maybeLease) =>
        debuggerClient.fibers({ headers: leaseHeaders(maybeLease), query: { detail: "complete" } }).pipe(
          read("fibers"),
          Effect.catchTags(capturedErrors),
          Effect.map((view) => ({
            attachmentGeneration: view.attachmentGeneration,
            pauseGeneration: view.pauseGeneration,
            value: view.fibers,
          })),
        ),
      ),
      reveal: Effect.fn("DebugAuthority.reveal")((maybeLease) =>
        debuggerClient.reveal({ headers: leaseHeaders(maybeLease), query: { detail: "complete" } }).pipe(
          read("reveal"),
          Effect.catchTags(capturedErrors),
          Effect.map((view) => ({
            attachmentGeneration: view.attachmentGeneration,
            pauseGeneration: view.pauseGeneration,
            value: { location: view.location, values: view.values },
          })),
        ),
      ),
      children: Effect.fn("DebugAuthority.children")((request) =>
        debuggerClient
          .object({
            headers: leaseHeaders(request.lease),
            params: { objectId: request.objectId },
            query: { pauseGeneration: request.pauseGeneration, detail: "complete" },
          })
          .pipe(
            read("children"),
            Effect.catchTags({ InspectorError: capturedErrors.InspectorError }),
            Effect.map((view) => view.variables),
          ),
      ),
    })
  }),
)
