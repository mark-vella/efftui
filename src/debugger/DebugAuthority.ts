import * as Array from "effect/Array"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as DateTime from "effect/DateTime"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Scheduler from "effect/Scheduler"
import * as Scope from "effect/Scope"
import * as Semaphore from "effect/Semaphore"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"
import * as SecureRandom from "effect/crypto/SecureRandom"
import * as Base64Url from "effect/encoding/Base64Url"

import { BunCrypto } from "@effect/platform-bun"
import { DefaultAgentIdleTimeoutSeconds } from "@efftui/config/defaults.ts"
import type { SourceLocation } from "@efftui/editor/SourceLocation.ts"
import type { SessionRequestFailed } from "@efftui/session/error.ts"
import { ProjectionRevision } from "@efftui/session/projection.ts"
import type { Projection } from "@efftui/session/projection.ts"

import { CurrentSession, currentSessionLayer } from "./CurrentSession.ts"
import * as EffectDebugger from "./EffectDebugger.ts"
import type * as InspectorClient from "./InspectorClient.ts"
import * as DebuggerDomain from "./domain.ts"

export * from "./domain.ts"

export { DefaultAgentIdleTimeoutSeconds } from "@efftui/config/defaults.ts"

export const AgentIdleTimeout = Context.Reference<Duration.Duration>("efftui/debugger/AgentIdleTimeout", {
  defaultValue: () => Duration.seconds(DefaultAgentIdleTimeoutSeconds),
})

export const TuiReconnectGrace = Context.Reference<Duration.Duration>("efftui/debugger/TuiReconnectGrace", {
  defaultValue: () => Duration.seconds(10),
})

/** How long an HTTP-admitted TUI lease may wait for its first authenticated event stream. */
export const TuiInitialBindingTimeout = Context.Reference<Duration.Duration>(
  "efftui/debugger/TuiInitialBindingTimeout",
  {
    defaultValue: () => Duration.seconds(10),
  },
)

/** The HTTP boundary sets this for lease admissions; direct embedded admissions remain unbounded. */
export const RemoteLeaseAdmission = Context.Reference<boolean>("efftui/debugger/RemoteLeaseAdmission", {
  defaultValue: () => false,
})

export type AttachRequest = {
  readonly consumer: DebuggerDomain.Consumer
  readonly lease: Option.Option<DebuggerDomain.LeaseToken>
  readonly url: InspectorClient.InspectorUrl
}

/** `leaseGeneration` and `authorityId` are absent when a session that predates them answered. */
export type Leased = {
  readonly lease: DebuggerDomain.LeaseToken
  readonly leaseGeneration: Option.Option<DebuggerDomain.LeaseGeneration>
  readonly authorityId: Option.Option<DebuggerDomain.AuthorityId>
}

export type Attached = Leased & {
  readonly attachmentGeneration: DebuggerDomain.AttachmentGeneration
  readonly dialect: InspectorClient.Dialect
  /** Whether an earlier holder that never detached left pause-on-defects armed; attaching disarms it either way. */
  readonly foundPauseOnDefects: boolean
}

export type CommandRequest = {
  readonly lease: Option.Option<DebuggerDomain.LeaseToken>
  readonly attachmentGeneration: DebuggerDomain.AttachmentGeneration
}

export type InterruptRequest = CommandRequest & {
  readonly pauseGeneration: DebuggerDomain.PauseGeneration
  readonly fiberId: EffectDebugger.FiberId
}

export type PauseOnDefectsRequest = CommandRequest & { readonly enabled: boolean }

export type ChildrenRequest = {
  readonly lease: Option.Option<DebuggerDomain.LeaseToken>
  readonly pauseGeneration: DebuggerDomain.PauseGeneration
  readonly objectId: EffectDebugger.RemoteObjectId
}

export type Captured<A> = {
  readonly attachmentGeneration: DebuggerDomain.AttachmentGeneration
  readonly pauseGeneration: DebuggerDomain.PauseGeneration
  readonly value: A
}

type CommandFailure =
  | DebuggerDomain.NotAttached
  | DebuggerDomain.LeaseHeld
  | DebuggerDomain.StaleState
  | DebuggerDomain.CommandBusy
  | DebuggerDomain.OutcomeUnknown

type ReadFailure =
  | DebuggerDomain.NotAttached
  | DebuggerDomain.NotPaused
  | EffectDebugger.DebuggerError
  | SessionRequestFailed

type CapturedRead<A> = (maybeLease: Option.Option<DebuggerDomain.LeaseToken>) => Effect.Effect<Captured<A>, ReadFailure>

type Lease = {
  readonly token: DebuggerDomain.LeaseToken
  readonly generation: DebuggerDomain.LeaseGeneration
  readonly consumer: DebuggerDomain.Consumer
  readonly lastSeen: DateTime.Utc
  readonly inFlight: number
  readonly streamBound: boolean
  readonly initialBindingDeadline: Option.Option<DateTime.Utc>
}

type Capture = {
  readonly context: Deferred.Deferred<ReadonlyArray<EffectDebugger.Variable>, EffectDebugger.DebuggerError>
  readonly spanStack: Deferred.Deferred<ReadonlyArray<EffectDebugger.SpanFrame>, EffectDebugger.DebuggerError>
  readonly fibers: Deferred.Deferred<ReadonlyArray<EffectDebugger.FiberInfo>, EffectDebugger.DebuggerError>
  readonly reveal: Deferred.Deferred<EffectDebugger.PauseReveal, EffectDebugger.DebuggerError>
}

type Pause = {
  readonly generation: DebuggerDomain.PauseGeneration
  readonly reason: string
  readonly location: Option.Option<SourceLocation>
  readonly capture: Capture
}

type Attachment = {
  readonly generation: DebuggerDomain.AttachmentGeneration
  readonly url: InspectorClient.InspectorUrl
  readonly session: EffectDebugger.DebugSession
  readonly scope: Scope.Closeable
  readonly pauseOnDefects: boolean
  readonly pause: Option.Option<Pause>
}

type Control = Data.TaggedEnum<{
  Free: {}
  Leased: { readonly lease: Lease }
  Attaching: { readonly lease: Lease; readonly url: InspectorClient.InspectorUrl; readonly acquired: boolean }
  Attached: { readonly lease: Lease; readonly attachment: Attachment }
  Detaching: { readonly attachment: Attachment }
}>

const Control = Data.taggedEnum<Control>()

type State = {
  readonly control: Control
  readonly agentControl: boolean
  readonly agentControlSetBy: Option.Option<DebuggerDomain.Consumer>
  readonly attachments: number
  readonly pauses: number
  readonly leases: number
  readonly ended: ReadonlyArray<{ readonly token: DebuggerDomain.LeaseToken; readonly end: DebuggerDomain.LeaseEnd }>
  readonly revision: number
  readonly change: DebuggerDomain.DebuggerChange
}

type Started = {
  readonly lease: Lease
  readonly acquired: boolean
  readonly previous: Option.Option<Attachment>
}

type IdleBound = { readonly after: Duration.Duration; readonly reason: DebuggerDomain.DetachReason }

type Ending = {
  readonly holder: DebuggerDomain.Consumer
  readonly reason: DebuggerDomain.DetachReason
  readonly attachment: Option.Option<Attachment>
}

const rememberedEnds = 32

const detachGrace = Duration.seconds(1)

const tokenBytes = 32

const initialState: State = {
  control: Control.Free(),
  agentControl: false,
  agentControlSetBy: Option.none(),
  attachments: 0,
  pauses: 0,
  leases: 0,
  ended: [],
  revision: 0,
  change: DebuggerDomain.DebuggerChange.cases.Started.make({}),
}

const changed = (state: State, change: DebuggerDomain.DebuggerChange): State => ({
  ...state,
  revision: state.revision + 1,
  change,
})

const leaseOf = Control.$match({
  Free: () => Option.none<Lease>(),
  Leased: (leased) => Option.some(leased.lease),
  Attaching: (attaching) => Option.some(attaching.lease),
  Attached: (attached) => Option.some(attached.lease),
  Detaching: () => Option.none<Lease>(),
})

const withLease = (control: Control, f: (lease: Lease) => Lease): Control =>
  Control.$match(control, {
    Free: () => control,
    Leased: (leased) => Control.Leased({ lease: f(leased.lease) }),
    Attaching: (attaching) => Control.Attaching({ ...attaching, lease: f(attaching.lease) }),
    Attached: (attached) => Control.Attached({ lease: f(attached.lease), attachment: attached.attachment }),
    Detaching: () => control,
  })

const withAttachment = (
  state: State,
  generation: DebuggerDomain.AttachmentGeneration,
  f: (attachment: Attachment) => Attachment,
) =>
  Control.$match(state.control, {
    Attached: (attached) =>
      attached.attachment.generation === generation
        ? Option.some(Control.Attached({ lease: attached.lease, attachment: f(attached.attachment) }))
        : Option.none(),
    Free: () => Option.none<Control>(),
    Leased: () => Option.none<Control>(),
    Attaching: () => Option.none<Control>(),
    Detaching: () => Option.none<Control>(),
  })

const holds = (lease: Lease, maybeToken: Option.Option<DebuggerDomain.LeaseToken>) =>
  Option.contains(maybeToken, lease.token)

const endOf = (state: State, maybeToken: Option.Option<DebuggerDomain.LeaseToken>) =>
  Option.flatMap(maybeToken, (held) =>
    Option.map(
      Array.findFirst(state.ended, (ended) => ended.token === held),
      (ended) => ended.end,
    ),
  )

const leaseHeld = (state: State, maybeToken: Option.Option<DebuggerDomain.LeaseToken>, held: Lease) =>
  DebuggerDomain.LeaseHeld.make({ holder: held.consumer, lastSeen: held.lastSeen, lease: endOf(state, maybeToken) })

const attachedState = (attachment: Attachment): DebuggerDomain.DebuggerState =>
  Option.match(attachment.pause, {
    onNone: () =>
      DebuggerDomain.DebuggerState.cases.Running.make({
        url: attachment.url.href,
        dialect: attachment.session.dialect,
        pauseOnDefects: attachment.pauseOnDefects,
      }),
    onSome: (pause) =>
      DebuggerDomain.DebuggerState.cases.Paused.make({
        url: attachment.url.href,
        dialect: attachment.session.dialect,
        pauseOnDefects: attachment.pauseOnDefects,
        reason: pause.reason,
        location: pause.location,
      }),
  })

const debuggerState = Control.$match({
  Free: () => DebuggerDomain.DebuggerState.cases.Detached.make({}),
  Leased: () => DebuggerDomain.DebuggerState.cases.Detached.make({}),
  Attaching: (attaching) => DebuggerDomain.DebuggerState.cases.Attaching.make({ url: attaching.url.href }),
  Attached: (attached) => attachedState(attached.attachment),
  Detaching: (detaching) => attachedState(detaching.attachment),
})

const statusOf = (authorityId: DebuggerDomain.AuthorityId, state: State): DebuggerDomain.DebuggerStatus => ({
  state: debuggerState(state.control),
  attachmentGeneration: DebuggerDomain.AttachmentGeneration.make(state.attachments),
  pauseGeneration: DebuggerDomain.PauseGeneration.make(state.pauses),
  leaseGeneration: Option.some(DebuggerDomain.LeaseGeneration.make(state.leases)),
  authorityId: Option.some(authorityId),
  controller: Option.map(leaseOf(state.control), (lease) => ({ consumer: lease.consumer, lastSeen: lease.lastSeen })),
  agentControl: state.agentControl,
  agentControlSetBy: state.agentControlSetBy,
})

const remembered = (state: State, token: DebuggerDomain.LeaseToken, end: DebuggerDomain.LeaseEnd) =>
  Array.takeRight([...state.ended, { token, end }], rememberedEnds)

type Transition<A> = readonly [A, State]

const ending = (
  state: State,
  which: (lease: Lease, maybeAttachment: Option.Option<Attachment>) => boolean,
  reason: DebuggerDomain.DetachReason,
  at: DateTime.Utc,
): Transition<Option.Option<Ending>> => {
  const unchanged: Transition<Option.Option<Ending>> = [Option.none(), state]

  const end = (lease: Lease, control: Control): State => ({
    ...state,
    control,
    ended: remembered(state, lease.token, { holder: lease.consumer, reason, at }),
  })

  const ended = (lease: Lease, maybeAttachment: Option.Option<Attachment>) =>
    Option.some({ holder: lease.consumer, reason, attachment: maybeAttachment })

  return Control.$match(state.control, {
    Leased: (leased): Transition<Option.Option<Ending>> =>
      which(leased.lease, Option.none())
        ? [
            ended(leased.lease, Option.none()),
            changed(
              end(leased.lease, Control.Free()),
              DebuggerDomain.DebuggerChange.cases.LeaseEnded.make({ holder: leased.lease.consumer, reason }),
            ),
          ]
        : unchanged,
    Attached: (attached): Transition<Option.Option<Ending>> =>
      which(attached.lease, Option.some(attached.attachment))
        ? [
            ended(attached.lease, Option.some(attached.attachment)),
            end(attached.lease, Control.Detaching({ attachment: attached.attachment })),
          ]
        : unchanged,
    Free: () => unchanged,
    Attaching: () => unchanged,
    Detaching: () => unchanged,
  })
}

const pausedNow = (state: State, maybeToken: Option.Option<DebuggerDomain.LeaseToken>) =>
  Control.$match(state.control, {
    Attached: (attached) =>
      Option.match(attached.attachment.pause, {
        onNone: () => Effect.fail(DebuggerDomain.NotPaused.make({})),
        onSome: (pause) => Effect.succeed({ attachment: attached.attachment, pause }),
      }),
    Free: () => Effect.fail(DebuggerDomain.NotAttached.make({ lease: endOf(state, maybeToken) })),
    Leased: () => Effect.fail(DebuggerDomain.NotAttached.make({ lease: endOf(state, maybeToken) })),
    Attaching: () => Effect.fail(DebuggerDomain.NotAttached.make({ lease: endOf(state, maybeToken) })),
    Detaching: () => Effect.fail(DebuggerDomain.NotAttached.make({ lease: endOf(state, maybeToken) })),
  })

const heldAttachment = (state: State, maybeToken: Option.Option<DebuggerDomain.LeaseToken>) =>
  Control.$match(state.control, {
    Attached: (attached) =>
      holds(attached.lease, maybeToken)
        ? Effect.succeed({ lease: attached.lease, attachment: attached.attachment })
        : Effect.fail(leaseHeld(state, maybeToken, attached.lease)),
    Attaching: (): Effect.Effect<never, DebuggerDomain.CommandBusy> => Effect.fail(DebuggerDomain.CommandBusy.make({})),
    Free: () => Effect.fail(DebuggerDomain.NotAttached.make({ lease: endOf(state, maybeToken) })),
    Leased: () => Effect.fail(DebuggerDomain.NotAttached.make({ lease: endOf(state, maybeToken) })),
    Detaching: () => Effect.fail(DebuggerDomain.NotAttached.make({ lease: endOf(state, maybeToken) })),
  })

const heldLease = (state: State, maybeToken: Option.Option<DebuggerDomain.LeaseToken>) => {
  const holding = (lease: Lease) =>
    holds(lease, maybeToken) ? Effect.void : Effect.fail(leaseHeld(state, maybeToken, lease))

  return Control.$match(state.control, {
    Leased: (leased) => holding(leased.lease),
    Attached: (attached) => holding(attached.lease),
    Attaching: (): Effect.Effect<never, DebuggerDomain.CommandBusy> => Effect.fail(DebuggerDomain.CommandBusy.make({})),
    Free: () => Effect.fail(DebuggerDomain.NotAttached.make({ lease: endOf(state, maybeToken) })),
    Detaching: () => Effect.fail(DebuggerDomain.NotAttached.make({ lease: endOf(state, maybeToken) })),
  })
}

const currentGeneration = (attachment: Attachment, requested: DebuggerDomain.AttachmentGeneration) =>
  attachment.generation === requested
    ? Effect.void
    : Effect.fail(
        DebuggerDomain.StaleState.make({ generation: "attachment", requested, current: attachment.generation }),
      )

const pausedAt = (
  attachment: Attachment,
  requested: DebuggerDomain.PauseGeneration,
): Effect.Effect<void, DebuggerDomain.NotPaused | DebuggerDomain.StaleState> =>
  Option.match(attachment.pause, {
    onNone: () => Effect.fail(DebuggerDomain.NotPaused.make({})),
    onSome: (pause) =>
      pause.generation === requested
        ? Effect.void
        : Effect.fail(DebuggerDomain.StaleState.make({ generation: "pause", requested, current: pause.generation })),
  })

const holderLog = (holder: DebuggerDomain.Consumer) => ({ "debugger.consumer": DebuggerDomain.consumerLabel(holder) })

const logLeaseEnd = DebuggerDomain.DetachReason.match({
  DebuggeeExited: () => Effect.logInfo("Debugger lease ended because the debuggee exited"),
  HolderReleased: () => Effect.logInfo("Debugger lease ended because its holder released it"),
  HolderIdle: (idle) =>
    Effect.logInfo("Debugger lease ended because its holder was idle").pipe(
      Effect.annotateLogs({ "debugger.idleTimeout": Duration.format(idle.idleTimeout) }),
    ),
  HolderDisconnected: (disconnected) =>
    Effect.logInfo("Debugger lease ended because its holder's event stream stayed closed").pipe(
      Effect.annotateLogs({ "debugger.reconnectGrace": Duration.format(disconnected.grace) }),
    ),
  AgentControlRevoked: () => Effect.logInfo("Debugger lease ended because agent control was turned off"),
  SessionClosed: () => Effect.logInfo("Debugger lease ended because the session closed"),
})

const logDetach = DebuggerDomain.DetachReason.match({
  DebuggeeExited: () => Effect.logInfo("Debugger detached because the debuggee exited"),
  HolderReleased: () => Effect.logInfo("Debugger detached because its holder released it"),
  HolderIdle: (idle) =>
    Effect.logInfo("Debugger detached because its holder was idle").pipe(
      Effect.annotateLogs({ "debugger.idleTimeout": Duration.format(idle.idleTimeout) }),
    ),
  HolderDisconnected: (disconnected) =>
    Effect.logInfo("Debugger detached because its holder's event stream stayed closed").pipe(
      Effect.annotateLogs({ "debugger.reconnectGrace": Duration.format(disconnected.grace) }),
    ),
  AgentControlRevoked: () => Effect.logInfo("Debugger detached because agent control was turned off"),
  SessionClosed: () => Effect.logInfo("Debugger detached because the session closed"),
})

const logChange = DebuggerDomain.DebuggerChange.match({
  Started: () => Effect.void,
  LeaseAcquired: (acquired) =>
    Effect.logInfo("Debugger lease acquired").pipe(Effect.annotateLogs(holderLog(acquired.holder))),
  LeaseEnded: (ended) => logLeaseEnd(ended.reason).pipe(Effect.annotateLogs(holderLog(ended.holder))),
  Attaching: (attaching) => Effect.logInfo("Debugger attaching").pipe(Effect.annotateLogs(holderLog(attaching.holder))),
  Attached: (attached) =>
    (attached.foundPauseOnDefects
      ? Effect.logWarning("Debugger attached and disarmed pause-on-defects that an earlier holder left armed")
      : Effect.logInfo("Debugger attached")
    ).pipe(Effect.annotateLogs(holderLog(attached.holder))),
  AttachFailed: (failed) =>
    Effect.logInfo("Debugger attach failed").pipe(Effect.annotateLogs(holderLog(failed.holder))),
  Paused: () => Effect.void,
  Resumed: () => Effect.void,
  Detached: (detached) => logDetach(detached.reason).pipe(Effect.annotateLogs(holderLog(detached.holder))),
  PauseOnDefectsSet: (set) =>
    Effect.logInfo(set.enabled ? "Debugger pause-on-defects turned on" : "Debugger pause-on-defects turned off").pipe(
      Effect.annotateLogs(holderLog(set.holder)),
    ),
  AgentControlSet: (set) =>
    Effect.logInfo(set.enabled ? "Agent debugger control turned on" : "Agent debugger control turned off").pipe(
      Effect.annotateLogs(holderLog(set.by)),
    ),
})

const outcomeUnknown = (command: DebuggerDomain.DebuggerCommand) => (timedOut: InspectorClient.InspectorTimedOut) =>
  Effect.fail(DebuggerDomain.OutcomeUnknown.make({ command, timeout: timedOut.timeout }))

const initiallyExpired = (lease: Lease, at: DateTime.Utc) =>
  !lease.streamBound &&
  Option.exists(
    lease.initialBindingDeadline,
    (deadline) => DateTime.toEpochMillis(at) >= DateTime.toEpochMillis(deadline),
  )

/** Reads the clock and starts the sleep in one turn: a yield between them would wake the sleeper that much too late. */
const sleepUntil = (deadline: DateTime.Utc) =>
  DateTime.now.pipe(
    Effect.flatMap((now) => now.pipe(DateTime.distance(deadline), Effect.sleep)),
    Effect.provideService(Scheduler.PreventSchedulerYield, true),
  )

const reconcile = (session: EffectDebugger.DebugSession) =>
  session.pauseOnDefects.pipe(Effect.tap((found) => (found ? session.setPauseOnDefects(false) : Effect.void)))

const startAttaching = (
  state: State,
  request: AttachRequest,
  admitted: Omit<Lease, "generation">,
): Transition<
  Result.Result<Started, DebuggerDomain.LeaseHeld | DebuggerDomain.AgentControlDisabled | DebuggerDomain.CommandBusy>
> => {
  const attaching = (
    lease: Lease,
    isNew: boolean,
    maybePrevious: Option.Option<Attachment>,
  ): Transition<Result.Result<Started>> =>
    [
      Result.succeed({ lease, acquired: isNew, previous: maybePrevious }),
      changed(
        {
          ...state,
          control: Control.Attaching({ lease, url: request.url, acquired: isNew }),
          leases: lease.generation,
        },
        DebuggerDomain.DebuggerChange.cases.Attaching.make({ holder: lease.consumer }),
      ),
    ] as const

  return Control.$match(state.control, {
    Free: () =>
      request.consumer.kind === "agent" && !state.agentControl
        ? ([Result.fail(DebuggerDomain.AgentControlDisabled.make({})), state] as const)
        : attaching(
            { ...admitted, generation: DebuggerDomain.LeaseGeneration.make(state.leases + 1) },
            true,
            Option.none(),
          ),
    Leased: (leased) =>
      holds(leased.lease, request.lease)
        ? attaching(leased.lease, false, Option.none())
        : ([Result.fail(leaseHeld(state, request.lease, leased.lease)), state] as const),
    Attached: (attached) =>
      holds(attached.lease, request.lease)
        ? attaching(attached.lease, false, Option.some(attached.attachment))
        : ([Result.fail(leaseHeld(state, request.lease, attached.lease)), state] as const),
    Attaching: (attaching) => [Result.fail(leaseHeld(state, request.lease, attaching.lease)), state] as const,
    Detaching: () => [Result.fail(DebuggerDomain.CommandBusy.make({})), state] as const,
  })
}

/**
 * The one owner of the debugger attachment for every consumer.
 *
 * - One attachment and one controller lease. Readers need no lease; every other call names the lease it holds, and a
 *   call that holds it renews it. Attaching acquires the lease when it is free.
 * - The lease and the attachment end together: when the holder detaches or releases, when the debuggee exits, when an
 *   agent holder is idle for `AgentIdleTimeout` with no lease-bearing call in flight, when a stream-bound TUI holder
 *   has nothing in flight for `TuiReconnectGrace`, when agent control is turned off while an agent holds it, and when
 *   the authority closes. A remotely admitted TUI holder must bind within `TuiInitialBindingTimeout`; direct
 *   embedded holders remain unbounded before binding. Detaching runs the session's
 *   finalizer, which disarms pause-on-defects, and `Detached` is published after it completes.
 * - Commands carry the attachment generation they were issued against, and `interrupt` its pause generation too. A
 *   mismatch fails with `StaleState` and runs nothing. A command while another is in flight fails with `CommandBusy`.
 * - A command whose request was written but got no reply fails with `OutcomeUnknown` and is not retried.
 * - Each pause's context, span stack, fibers and defect reveal are read once, when it pauses, for every reader. An
 *   interrupt reads the fibers again.
 */
export class DebugAuthority extends Context.Service<
  DebugAuthority,
  {
    readonly observations: Stream.Stream<Projection<DebuggerDomain.DebuggerUpdate>>
    readonly status: Effect.Effect<DebuggerDomain.DebuggerStatus>
    /** The current status with the change that produced it, then each later change. */
    readonly changes: Stream.Stream<DebuggerDomain.DebuggerUpdate>
    readonly acquire: (
      consumer: DebuggerDomain.Consumer,
    ) => Effect.Effect<
      Leased,
      DebuggerDomain.LeaseHeld | DebuggerDomain.AgentControlDisabled | DebuggerDomain.CommandBusy | SessionRequestFailed
    >
    /**
     * Holder activity until the caller's scope closes: the holder cannot go idle meanwhile, and its idle period starts
     * at the close. Absent or non-holder tokens change nothing.
     */
    readonly leaseActivity: (
      maybeLease: Option.Option<DebuggerDomain.LeaseToken>,
    ) => Effect.Effect<void, never, Scope.Scope>
    /**
     * `leaseActivity` for the holder's event stream. It binds a TUI holder to its streams for the rest of its lease: the
     * holder ends once nothing it sent has been in flight for `TuiReconnectGrace`. Other holders are unaffected.
     */
    readonly bindStream: (
      maybeLease: Option.Option<DebuggerDomain.LeaseToken>,
    ) => Effect.Effect<void, never, Scope.Scope>
    readonly renew: (
      maybeLease: Option.Option<DebuggerDomain.LeaseToken>,
    ) => Effect.Effect<void, DebuggerDomain.LeaseHeld | DebuggerDomain.LeaseNotHeld | SessionRequestFailed>
    readonly release: (
      maybeLease: Option.Option<DebuggerDomain.LeaseToken>,
    ) => Effect.Effect<
      void,
      DebuggerDomain.LeaseHeld | DebuggerDomain.LeaseNotHeld | DebuggerDomain.CommandBusy | SessionRequestFailed
    >
    /**
     * Attaching while the lease already holds an attachment replaces it. Only the connect can be interrupted, even
     * under an uninterruptible caller, so the caller can record the outcome without a gap.
     */
    readonly attach: (
      request: AttachRequest,
    ) => Effect.Effect<
      Attached,
      | DebuggerDomain.LeaseHeld
      | DebuggerDomain.AgentControlDisabled
      | DebuggerDomain.CommandBusy
      | EffectDebugger.DebuggerError
      | EffectDebugger.InstrumentationConflict
      | EffectDebugger.DebuggerAlreadyAttached
      | SessionRequestFailed
    >
    /** Ends the lease and whatever it holds attached. */
    readonly detach: (
      maybeLease: Option.Option<DebuggerDomain.LeaseToken>,
    ) => Effect.Effect<
      void,
      DebuggerDomain.NotAttached | DebuggerDomain.LeaseHeld | DebuggerDomain.CommandBusy | SessionRequestFailed
    >
    readonly pause: (
      request: CommandRequest,
    ) => Effect.Effect<void, CommandFailure | InspectorClient.InspectorError | SessionRequestFailed>
    readonly resume: (
      request: CommandRequest,
    ) => Effect.Effect<void, CommandFailure | InspectorClient.InspectorError | SessionRequestFailed>
    readonly interrupt: (
      request: InterruptRequest,
    ) => Effect.Effect<
      void,
      | CommandFailure
      | DebuggerDomain.NotPaused
      | EffectDebugger.DebuggerError
      | EffectDebugger.FiberNotFound
      | SessionRequestFailed
    >
    readonly setPauseOnDefects: (
      request: PauseOnDefectsRequest,
    ) => Effect.Effect<void, CommandFailure | EffectDebugger.DebuggerError | SessionRequestFailed>
    readonly setAgentControl: (request: {
      readonly enabled: boolean
      readonly by: DebuggerDomain.Consumer
    }) => Effect.Effect<void, SessionRequestFailed>
    readonly context: CapturedRead<ReadonlyArray<EffectDebugger.Variable>>
    readonly spanStack: CapturedRead<ReadonlyArray<EffectDebugger.SpanFrame>>
    readonly fibers: CapturedRead<ReadonlyArray<EffectDebugger.FiberInfo>>
    readonly reveal: CapturedRead<EffectDebugger.PauseReveal>
    readonly children: (
      request: ChildrenRequest,
    ) => Effect.Effect<
      ReadonlyArray<EffectDebugger.Variable>,
      | DebuggerDomain.NotAttached
      | DebuggerDomain.NotPaused
      | DebuggerDomain.StaleState
      | InspectorClient.InspectorError
      | SessionRequestFailed
    >
  }
>()("@markvella/efftui/debugger/DebugAuthority") {}

export const debugAuthorityWithoutDependenciesLayer = Layer.effect(
  DebugAuthority,
  Effect.gen(function* () {
    const current = yield* CurrentSession
    const random = yield* SecureRandom.SecureRandom
    const authorityId = yield* random.uuidV4().pipe(Effect.map((uuid) => DebuggerDomain.AuthorityId.make(uuid)))
    const idleTimeout = yield* AgentIdleTimeout
    const reconnectGrace = yield* TuiReconnectGrace
    const initialBindingTimeout = yield* TuiInitialBindingTimeout
    const lifetime = yield* Effect.scope
    const states = yield* SubscriptionRef.make(initialState)
    const commands = yield* Semaphore.make(1)

    const commit = <A>(f: (state: State) => readonly [A, State]) =>
      SubscriptionRef.modify(states, (state) => {
        const [result, next] = f(state)

        const maybeChange =
          next.revision === state.revision ? Option.none<DebuggerDomain.DebuggerChange>() : Option.some(next.change)

        return [[result, maybeChange] as const, next]
      }).pipe(
        Effect.tap(([, maybeChange]) => Option.match(maybeChange, { onNone: () => Effect.void, onSome: logChange })),
        Effect.map(([result]) => result),
      )

    const commitResult = <A, E>(f: (state: State) => readonly [Result.Result<A, E>, State]) =>
      commit(f).pipe(Effect.flatMap(Effect.fromResult))

    const mintToken = random
      .randomBytes(tokenBytes)
      .pipe(Effect.map((bytes) => DebuggerDomain.LeaseToken.make(Base64Url.encode(bytes))))

    const begin = (maybeToken: Option.Option<DebuggerDomain.LeaseToken>, bindsStream: boolean) =>
      DateTime.now.pipe(
        Effect.flatMap((at) =>
          commit((state) =>
            leaseOf(state.control).pipe(
              Option.filter((lease) => holds(lease, maybeToken) && !initiallyExpired(lease, at)),
              Option.match({
                onNone: () => [Option.none<{ readonly lease: Lease; readonly newlyBound: boolean }>(), state] as const,
                onSome: (held) => {
                  const lease: Lease = {
                    ...held,
                    inFlight: held.inFlight + 1,
                    streamBound: held.streamBound || (bindsStream && held.consumer.kind === "tui"),
                  }

                  return [
                    Option.some({ lease, newlyBound: lease.streamBound && !held.streamBound }),
                    { ...state, control: withLease(state.control, () => lease) },
                  ] as const
                },
              }),
            ),
          ),
        ),
      )

    const end = (maybeToken: Option.Option<DebuggerDomain.LeaseToken>) =>
      DateTime.now.pipe(
        Effect.flatMap((lastSeen) =>
          commit((state) => [
            undefined,
            {
              ...state,
              control: withLease(state.control, (lease) =>
                holds(lease, maybeToken) ? { ...lease, inFlight: lease.inFlight - 1, lastSeen } : lease,
              ),
            },
          ]),
        ),
      )

    const endIfHeld = (maybeToken: Option.Option<DebuggerDomain.LeaseToken>) => (maybeHeld: Option.Option<unknown>) =>
      Option.isSome(maybeHeld) ? end(maybeToken) : Effect.void

    const leaseActivity = Effect.fn("DebugAuthority.leaseActivity")(function* (
      maybeToken: Option.Option<DebuggerDomain.LeaseToken>,
    ) {
      yield* Effect.acquireRelease(begin(maybeToken, false), endIfHeld(maybeToken))
    })

    const withLeaseActivity = <A, E, R>(
      maybeToken: Option.Option<DebuggerDomain.LeaseToken>,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.acquireUseRelease(begin(maybeToken, false), () => effect, endIfHeld(maybeToken))

    const detached = (ended: Ending) =>
      Option.match(ended.attachment, {
        onNone: () => Effect.void,
        onSome: (detaching) =>
          Scope.close(detaching.scope, Exit.void).pipe(
            Effect.andThen(current.detach),
            Effect.andThen(
              commit((state) =>
                Control.$is("Detaching")(state.control) && state.control.attachment.generation === detaching.generation
                  ? [
                      undefined,
                      changed(
                        { ...state, control: Control.Free() },
                        DebuggerDomain.DebuggerChange.cases.Detached.make({
                          holder: ended.holder,
                          reason: ended.reason,
                        }),
                      ),
                    ]
                  : [undefined, state],
              ),
            ),
          ),
      })

    const detachClaimed = (claim: Effect.Effect<Option.Option<Ending>>, run: (ended: Ending) => Effect.Effect<void>) =>
      claim.pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.succeedNone,
            onSome: (ended) => run(ended).pipe(Effect.forkIn(lifetime), Effect.asSome),
          }),
        ),
        Effect.uninterruptible,
        Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: Fiber.join })),
      )

    const claimEnd = (
      which: (lease: Lease, maybeAttachment: Option.Option<Attachment>) => boolean,
      reason: DebuggerDomain.DetachReason,
    ) => DateTime.now.pipe(Effect.flatMap((at) => commit((state) => ending(state, which, reason, at))))

    const detachedAfterCommand = (ended: Ending) => commands.withPermits(1)(detached(ended))

    const endLease = (
      which: (lease: Lease, maybeAttachment: Option.Option<Attachment>) => boolean,
      reason: DebuggerDomain.DetachReason,
    ) => detachClaimed(claimEnd(which, reason), detachedAfterCommand)

    const idleBoundOf = (lease: Lease): Option.Option<IdleBound> => {
      if (lease.consumer.kind === "agent") {
        return Option.some({
          after: idleTimeout,
          reason: DebuggerDomain.DetachReason.cases.HolderIdle.make({ idleTimeout }),
        })
      }

      return lease.streamBound
        ? Option.some({
            after: reconnectGrace,
            reason: DebuggerDomain.DetachReason.cases.HolderDisconnected.make({ grace: reconnectGrace }),
          })
        : Option.none()
    }

    const watchIdle = Effect.fnUntraced(function* (token: DebuggerDomain.LeaseToken, bound: IdleBound) {
      while (true) {
        const now = yield* DateTime.now
        const { control } = yield* SubscriptionRef.get(states)

        const maybeDeadline = leaseOf(control).pipe(
          Option.filter((lease) => lease.token === token),
          Option.map((lease) =>
            DateTime.addDuration(
              lease.inFlight > 0 || Control.$is("Attaching")(control) ? now : lease.lastSeen,
              bound.after,
            ),
          ),
        )

        if (Option.isNone(maybeDeadline)) {
          return
        }

        if (DateTime.isLessThanOrEqualTo(maybeDeadline.value, now)) {
          yield* endLease(
            (lease) =>
              lease.token === token &&
              lease.inFlight === 0 &&
              Duration.isGreaterThanOrEqualTo(DateTime.distance(lease.lastSeen, now), bound.after),
            bound.reason,
          )
        } else {
          yield* sleepUntil(maybeDeadline.value)
        }
      }
    })

    const watchIdleIfBounded = (lease: Lease) =>
      Option.match(idleBoundOf(lease), {
        onNone: () => Effect.void,
        onSome: (bound) => watchIdle(lease.token, bound).pipe(Effect.forkIn(lifetime), Effect.asVoid),
      })

    const watchInitialBinding = (lease: Lease) =>
      Option.match(lease.initialBindingDeadline, {
        onNone: () => Effect.void,
        onSome: (deadline) =>
          sleepUntil(deadline).pipe(
            Effect.andThen(
              endLease(
                (held) => held.token === lease.token && !held.streamBound,
                DebuggerDomain.DetachReason.cases.HolderDisconnected.make({ grace: initialBindingTimeout }),
              ),
            ),
            Effect.forkIn(lifetime),
            Effect.asVoid,
          ),
      })

    const initialDeadline = Effect.fnUntraced(function* (consumer: DebuggerDomain.Consumer, admittedAt: DateTime.Utc) {
      const remote = yield* RemoteLeaseAdmission

      return remote && consumer.kind === "tui"
        ? admittedAt.pipe(DateTime.addDuration(initialBindingTimeout), Option.some)
        : Option.none<DateTime.Utc>()
    })

    const watchAdmitted = (lease: Lease) => watchInitialBinding(lease).pipe(Effect.andThen(watchIdleIfBounded(lease)))

    const bindStream = Effect.fn("DebugAuthority.bindStream")(function* (
      maybeToken: Option.Option<DebuggerDomain.LeaseToken>,
    ) {
      yield* Effect.acquireRelease(
        begin(maybeToken, true).pipe(
          Effect.tap(
            Option.match({
              onNone: () => Effect.void,
              onSome: (begun) => (begun.newlyBound ? watchIdleIfBounded(begun.lease) : Effect.void),
            }),
          ),
        ),
        endIfHeld(maybeToken),
      )
    })

    const startCapture = (session: EffectDebugger.DebugSession, capture: Capture) =>
      Effect.all(
        [
          Deferred.into(session.context, capture.context),
          Deferred.into(session.spanStack, capture.spanStack),
          Deferred.into(session.fibers, capture.fibers),
          Deferred.into(session.takePauseReveal, capture.reveal),
        ],
        { concurrency: "unbounded", discard: true },
      ).pipe(Effect.forkIn(lifetime), Effect.asVoid)

    const paused = Effect.fnUntraced(function* (
      attachment: Attachment,
      reason: string,
      maybeLocation: Option.Option<SourceLocation>,
    ) {
      const capture: Capture = {
        context: yield* Deferred.make<ReadonlyArray<EffectDebugger.Variable>, EffectDebugger.DebuggerError>(),
        spanStack: yield* Deferred.make<ReadonlyArray<EffectDebugger.SpanFrame>, EffectDebugger.DebuggerError>(),
        fibers: yield* Deferred.make<ReadonlyArray<EffectDebugger.FiberInfo>, EffectDebugger.DebuggerError>(),
        reveal: yield* Deferred.make<EffectDebugger.PauseReveal, EffectDebugger.DebuggerError>(),
      }

      yield* commit((state) => {
        const generation = DebuggerDomain.PauseGeneration.make(state.pauses + 1)

        return Option.match(
          withAttachment(state, attachment.generation, (attached) => ({
            ...attached,
            pause: Option.some({ generation, reason, location: maybeLocation, capture }),
          })),
          {
            onNone: () => [false, state] as const,
            onSome: (control) =>
              [
                true,
                changed(
                  { ...state, control, pauses: state.pauses + 1 },
                  DebuggerDomain.DebuggerChange.cases.Paused.make({}),
                ),
              ] as const,
          },
        )
      }).pipe(
        Effect.flatMap((recorded) => (recorded ? startCapture(attachment.session, capture) : Effect.void)),
        Effect.uninterruptible,
      )
    })

    const recaptureFibers = Effect.fnUntraced(function* (
      attachment: Attachment,
      generation: DebuggerDomain.PauseGeneration,
    ) {
      const fibers = yield* Deferred.make<ReadonlyArray<EffectDebugger.FiberInfo>, EffectDebugger.DebuggerError>()

      const recorded = yield* commit((state) =>
        Option.match(
          withAttachment(state, attachment.generation, (attached) => ({
            ...attached,
            pause: Option.map(attached.pause, (pause) =>
              pause.generation === generation ? { ...pause, capture: { ...pause.capture, fibers } } : pause,
            ),
          })),
          {
            onNone: () => [false, state] as const,
            onSome: (control) => [true, { ...state, control }] as const,
          },
        ),
      )

      if (recorded) {
        yield* Deferred.into(attachment.session.fibers, fibers).pipe(Effect.forkIn(lifetime))
      }
    })

    const resumed = (attachment: Attachment) =>
      commit((state) =>
        Option.match(
          withAttachment(state, attachment.generation, (attached) => ({ ...attached, pause: Option.none() })),
          {
            onNone: () => [undefined, state] as const,
            onSome: (control) =>
              Control.$is("Attached")(state.control) && Option.isSome(state.control.attachment.pause)
                ? ([
                    undefined,
                    changed({ ...state, control }, DebuggerDomain.DebuggerChange.cases.Resumed.make({})),
                  ] as const)
                : ([undefined, state] as const),
          },
        ),
      )

    const watch = (attachment: Attachment) =>
      attachment.session.state.pipe(
        Stream.runForEach(
          EffectDebugger.DebuggeeState.$match({
            Running: () => resumed(attachment),
            Paused: (pause) => paused(attachment, pause.reason, pause.location),
            Detached: () => Effect.void,
          }),
        ),
        Effect.andThen(
          endLease(
            (_lease, maybeAttached) =>
              Option.exists(maybeAttached, (held) => held.generation === attachment.generation),
            DebuggerDomain.DetachReason.cases.DebuggeeExited.make({}),
          ).pipe(Effect.forkIn(lifetime)),
        ),
      )

    const command = <A, E>(
      request: CommandRequest,
      run: (attachment: Attachment, lease: Lease) => Effect.Effect<A, E>,
    ) => {
      const check = SubscriptionRef.get(states).pipe(
        Effect.flatMap((state) => heldAttachment(state, request.lease)),
        Effect.tap((holding) => currentGeneration(holding.attachment, request.attachmentGeneration)),
      )

      return withLeaseActivity(
        request.lease,
        check.pipe(
          Effect.andThen(
            commands.withPermitsIfAvailable(1)(
              check.pipe(Effect.flatMap((holding) => run(holding.attachment, holding.lease))),
            ),
          ),
          Effect.flatMap((maybeOutcome) => Effect.fromOption(maybeOutcome, () => DebuggerDomain.CommandBusy.make({}))),
        ),
      )
    }

    const acquire = Effect.fn("DebugAuthority.acquire")(function* (consumer: DebuggerDomain.Consumer) {
      yield* Effect.annotateCurrentSpan(holderLog(consumer))
      const token = yield* mintToken
      const lastSeen = yield* DateTime.now
      const maybeInitialBindingDeadline = yield* initialDeadline(consumer, lastSeen)

      const lease = yield* commitResult<
        Lease,
        DebuggerDomain.LeaseHeld | DebuggerDomain.AgentControlDisabled | DebuggerDomain.CommandBusy
      >((state) => {
        const acquired: Lease = {
          token,
          generation: DebuggerDomain.LeaseGeneration.make(state.leases + 1),
          consumer,
          lastSeen,
          inFlight: 0,
          streamBound: false,
          initialBindingDeadline: maybeInitialBindingDeadline,
        }

        if (consumer.kind === "agent" && !state.agentControl) {
          return [Result.fail(DebuggerDomain.AgentControlDisabled.make({})), state] as const
        }

        return Control.$match(state.control, {
          Free: () =>
            [
              Result.succeed(acquired),
              changed(
                { ...state, control: Control.Leased({ lease: acquired }), leases: acquired.generation },
                DebuggerDomain.DebuggerChange.cases.LeaseAcquired.make({ holder: consumer }),
              ),
            ] as const,
          Leased: (leased) => [Result.fail(leaseHeld(state, Option.none(), leased.lease)), state] as const,
          Attaching: (attaching) => [Result.fail(leaseHeld(state, Option.none(), attaching.lease)), state] as const,
          Attached: (attached) => [Result.fail(leaseHeld(state, Option.none(), attached.lease)), state] as const,
          Detaching: () => [Result.fail(DebuggerDomain.CommandBusy.make({})), state] as const,
        })
      }).pipe(Effect.tap(watchAdmitted), Effect.uninterruptible)

      return {
        lease: lease.token,
        leaseGeneration: Option.some(lease.generation),
        authorityId: Option.some(authorityId),
      } satisfies Leased
    })

    const renew = Effect.fn("DebugAuthority.renew")(function* (maybeToken: Option.Option<DebuggerDomain.LeaseToken>) {
      const lastSeen = yield* DateTime.now

      return yield* commitResult<void, DebuggerDomain.LeaseHeld | DebuggerDomain.LeaseNotHeld>((state) =>
        Option.match(leaseOf(state.control), {
          onNone: () =>
            [Result.fail(DebuggerDomain.LeaseNotHeld.make({ lease: endOf(state, maybeToken) })), state] as const,
          onSome: (lease) =>
            holds(lease, maybeToken)
              ? ([
                  Result.succeed(undefined),
                  { ...state, control: withLease(state.control, (held) => ({ ...held, lastSeen })) },
                ] as const)
              : ([Result.fail(leaseHeld(state, maybeToken, lease)), state] as const),
        }),
      )
    })

    const release = Effect.fn("DebugAuthority.release")(function* (
      maybeToken: Option.Option<DebuggerDomain.LeaseToken>,
    ) {
      const state = yield* SubscriptionRef.get(states)

      yield* Control.$match(state.control, {
        Attaching: (attaching) =>
          holds(attaching.lease, maybeToken)
            ? Effect.fail(DebuggerDomain.CommandBusy.make({}))
            : Effect.fail(leaseHeld(state, maybeToken, attaching.lease)),
        Leased: (leased) =>
          holds(leased.lease, maybeToken) ? Effect.void : Effect.fail(leaseHeld(state, maybeToken, leased.lease)),
        Attached: (attached) =>
          holds(attached.lease, maybeToken) ? Effect.void : Effect.fail(leaseHeld(state, maybeToken, attached.lease)),
        Free: () => Effect.fail(DebuggerDomain.LeaseNotHeld.make({ lease: endOf(state, maybeToken) })),
        Detaching: () => Effect.fail(DebuggerDomain.LeaseNotHeld.make({ lease: endOf(state, maybeToken) })),
      })

      yield* endLease((lease) => holds(lease, maybeToken), DebuggerDomain.DetachReason.cases.HolderReleased.make({}))
    })

    const connect = (url: InspectorClient.InspectorUrl) =>
      current
        .attach(url)
        .pipe(
          Effect.flatMap((session) =>
            reconcile(session).pipe(Effect.map((foundPauseOnDefects) => ({ session, foundPauseOnDefects }))),
          ),
        )

    const attachFailed = (token: DebuggerDomain.LeaseToken) =>
      DateTime.now.pipe(
        Effect.flatMap((at) =>
          commit((state) => {
            if (!Control.$is("Attaching")(state.control) || state.control.lease.token !== token) {
              return [undefined, state] as const
            }

            const { lease, acquired } = state.control

            if (initiallyExpired(lease, at)) {
              const reason = DebuggerDomain.DetachReason.cases.HolderDisconnected.make({ grace: initialBindingTimeout })

              return [
                undefined,
                changed(
                  {
                    ...state,
                    control: Control.Free(),
                    ended: remembered(state, token, { holder: lease.consumer, reason, at }),
                  },
                  DebuggerDomain.DebuggerChange.cases.LeaseEnded.make({ holder: lease.consumer, reason }),
                ),
              ] as const
            }

            const keeps = !acquired && (lease.consumer.kind === "tui" || state.agentControl)

            return [
              undefined,
              changed(
                { ...state, control: keeps ? Control.Leased({ lease }) : Control.Free() },
                DebuggerDomain.DebuggerChange.cases.AttachFailed.make({ holder: lease.consumer }),
              ),
            ] as const
          }),
        ),
      )

    const beforeInitialExpiry = (lease: Lease) =>
      Option.match(lease.initialBindingDeadline, {
        onNone: () => Effect.never,
        onSome: (deadline) =>
          sleepUntil(deadline).pipe(
            Effect.andThen(SubscriptionRef.get(states)),
            Effect.flatMap((state) =>
              Option.exists(leaseOf(state.control), (held) => held.token === lease.token && !held.streamBound)
                ? Effect.interrupt
                : Effect.never,
            ),
          ),
      })

    const attached = (session: EffectDebugger.DebugSession, scope: Scope.Closeable, foundPauseOnDefects: boolean) =>
      DateTime.now.pipe(
        Effect.flatMap((at) =>
          commit((state): Transition<Option.Option<Result.Result<Attachment, DebuggerDomain.AgentControlDisabled>>> => {
            if (!Control.$is("Attaching")(state.control) || initiallyExpired(state.control.lease, at)) {
              return [Option.none(), state]
            }

            const { lease, url } = state.control

            if (lease.consumer.kind === "agent" && !state.agentControl) {
              return [DebuggerDomain.AgentControlDisabled.make({}).pipe(Result.fail, Option.some), state]
            }

            const attachment: Attachment = {
              generation: DebuggerDomain.AttachmentGeneration.make(state.attachments + 1),
              url,
              session,
              scope,
              pauseOnDefects: false,
              pause: Option.none(),
            }

            return [
              Option.some(Result.succeed(attachment)),
              changed(
                { ...state, control: Control.Attached({ lease, attachment }), attachments: state.attachments + 1 },
                DebuggerDomain.DebuggerChange.cases.Attached.make({ holder: lease.consumer, foundPauseOnDefects }),
              ),
            ]
          }),
        ),
        Effect.flatMap((maybeResult) =>
          Option.match(maybeResult, { onNone: () => Effect.interrupt, onSome: Effect.fromResult }),
        ),
      )

    const attachHolding = Effect.fnUntraced(function* (request: AttachRequest, admitted: Omit<Lease, "generation">) {
      const started = yield* commitResult((state) => startAttaching(state, request, admitted))

      if (started.acquired) {
        yield* watchAdmitted(started.lease)
      }

      const scope = yield* Scope.fork(lifetime)

      const opened = yield* withLeaseActivity(
        Option.some(started.lease.token),
        Effect.gen(function* () {
          yield* Option.match(started.previous, {
            onNone: () => Effect.void,
            onSome: (previous) => Scope.close(previous.scope, Exit.void),
          })

          const { session, foundPauseOnDefects } = yield* connect(request.url).pipe(
            Effect.raceFirst(beforeInitialExpiry(started.lease)),
            Effect.interruptible,
          )

          const attachment = yield* attached(session, scope, foundPauseOnDefects)

          yield* watch(attachment).pipe(Effect.forkIn(scope))

          return { session, attachment, foundPauseOnDefects }
        }).pipe(
          Effect.onError(() =>
            Scope.close(scope, Exit.void).pipe(
              Effect.andThen(current.detach),
              Effect.andThen(attachFailed(started.lease.token)),
            ),
          ),
        ),
      )

      return {
        lease: started.lease.token,
        leaseGeneration: Option.some(started.lease.generation),
        authorityId: Option.some(authorityId),
        attachmentGeneration: opened.attachment.generation,
        dialect: opened.session.dialect,
        foundPauseOnDefects: opened.foundPauseOnDefects,
      } satisfies Attached
    }, Effect.uninterruptible)

    const attach = Effect.fn("DebugAuthority.attach")(function* (request: AttachRequest) {
      yield* Effect.annotateCurrentSpan({ ...holderLog(request.consumer), "debugger.url": request.url.href })

      const token = yield* mintToken
      const lastSeen = yield* DateTime.now
      const maybeInitialBindingDeadline = yield* initialDeadline(request.consumer, lastSeen)

      const admitted = {
        token,
        consumer: request.consumer,
        lastSeen,
        inFlight: 0,
        streamBound: false,
        initialBindingDeadline: maybeInitialBindingDeadline,
      }

      yield* SubscriptionRef.get(states).pipe(
        Effect.flatMap((state) => Effect.fromResult(startAttaching(state, request, admitted)[0])),
      )

      const maybeOutcome = yield* commands.withPermitsIfAvailable(1)(attachHolding(request, admitted))

      return yield* Effect.fromOption(maybeOutcome, () => DebuggerDomain.CommandBusy.make({}))
    })

    const detach = Effect.fn("DebugAuthority.detach")(function* (maybeToken: Option.Option<DebuggerDomain.LeaseToken>) {
      const check = SubscriptionRef.get(states).pipe(Effect.flatMap((state) => heldLease(state, maybeToken)))

      yield* check

      const maybeOutcome = yield* commands.withPermitsIfAvailable(1)(
        check.pipe(
          Effect.andThen(
            detachClaimed(
              claimEnd((lease) => holds(lease, maybeToken), DebuggerDomain.DetachReason.cases.HolderReleased.make({})),
              detached,
            ),
          ),
        ),
      )

      return yield* Effect.fromOption(maybeOutcome, () => DebuggerDomain.CommandBusy.make({}))
    })

    const pause = Effect.fn("DebugAuthority.pause")(function* (request: CommandRequest) {
      return yield* command(request, (attachment) =>
        attachment.session.pause.pipe(
          Effect.catchReason("InspectorError", "InspectorTimedOut", outcomeUnknown("pause")),
        ),
      )
    })

    const resume = Effect.fn("DebugAuthority.resume")(function* (request: CommandRequest) {
      return yield* command(request, (attachment) =>
        attachment.session.resume.pipe(
          Effect.catchReason("InspectorError", "InspectorTimedOut", outcomeUnknown("resume")),
        ),
      )
    })

    const interrupt = Effect.fn("DebugAuthority.interrupt")(function* (request: InterruptRequest) {
      yield* Effect.annotateCurrentSpan({ "debugger.fiberId": request.fiberId })

      return yield* command(request, (attachment) =>
        pausedAt(attachment, request.pauseGeneration).pipe(
          Effect.andThen(
            attachment.session
              .interruptFiber(request.fiberId)
              .pipe(Effect.ensuring(recaptureFibers(attachment, request.pauseGeneration))),
          ),
          Effect.catchReason("InspectorError", "InspectorTimedOut", outcomeUnknown("interrupt")),
        ),
      )
    })

    const setPauseOnDefects = Effect.fn("DebugAuthority.setPauseOnDefects")(function* (request: PauseOnDefectsRequest) {
      yield* Effect.annotateCurrentSpan({ "debugger.enabled": request.enabled })

      return yield* command(request, (attachment, lease) =>
        attachment.session.setPauseOnDefects(request.enabled).pipe(
          Effect.catchReason("InspectorError", "InspectorTimedOut", outcomeUnknown("setPauseOnDefects")),
          Effect.flatMap((enabled) =>
            commit((state) =>
              Option.match(
                withAttachment(state, attachment.generation, (held) => ({ ...held, pauseOnDefects: enabled })),
                {
                  onNone: () => [undefined, state] as const,
                  onSome: (control) =>
                    [
                      undefined,
                      changed(
                        { ...state, control },
                        DebuggerDomain.DebuggerChange.cases.PauseOnDefectsSet.make({ holder: lease.consumer, enabled }),
                      ),
                    ] as const,
                },
              ),
            ),
          ),
          Effect.uninterruptible,
        ),
      )
    })

    const setAgentControl = Effect.fn("DebugAuthority.setAgentControl")(function* (request: {
      readonly enabled: boolean
      readonly by: DebuggerDomain.Consumer
    }) {
      yield* Effect.annotateCurrentSpan({ ...holderLog(request.by), "debugger.agentControl": request.enabled })

      const flagged = commit((state) =>
        state.agentControl === request.enabled
          ? [undefined, state]
          : [
              undefined,
              changed(
                { ...state, agentControl: request.enabled, agentControlSetBy: Option.some(request.by) },
                DebuggerDomain.DebuggerChange.cases.AgentControlSet.make({ by: request.by, enabled: request.enabled }),
              ),
            ],
      )

      const revoked = request.enabled
        ? Effect.succeedNone
        : claimEnd(
            (lease) => lease.consumer.kind === "agent",
            DebuggerDomain.DetachReason.cases.AgentControlRevoked.make({}),
          )

      yield* detachClaimed(flagged.pipe(Effect.andThen(revoked)), detachedAfterCommand)
    })

    const detachedDuringRead = (
      generation: DebuggerDomain.AttachmentGeneration,
      maybeToken: Option.Option<DebuggerDomain.LeaseToken>,
      disconnected: InspectorClient.InspectorError,
    ) =>
      SubscriptionRef.changes(states).pipe(
        Stream.filter(
          (state) => !(Control.$is("Attached")(state.control) && state.control.attachment.generation === generation),
        ),
        Stream.runHead,
        Effect.timeoutOption(detachGrace),
        Effect.flatMap((maybeLeft): Effect.Effect<never, InspectorClient.InspectorError | DebuggerDomain.NotAttached> =>
          maybeLeft.pipe(
            Option.flatten,
            Option.match({
              onNone: () => Effect.fail(disconnected),
              onSome: (state) => Effect.fail(DebuggerDomain.NotAttached.make({ lease: endOf(state, maybeToken) })),
            }),
          ),
        ),
      )

    const captured = <A>(
      name: string,
      piece: (capture: Capture) => Deferred.Deferred<A, EffectDebugger.DebuggerError>,
    ): CapturedRead<A> =>
      Effect.fn(`DebugAuthority.${name}`)(function* (maybeToken: Option.Option<DebuggerDomain.LeaseToken>) {
        return yield* withLeaseActivity(
          maybeToken,
          SubscriptionRef.get(states).pipe(
            Effect.flatMap((state) => pausedNow(state, maybeToken)),
            Effect.flatMap((pausedState) =>
              Deferred.await(piece(pausedState.pause.capture)).pipe(
                Effect.catchReason("InspectorError", "InspectorDisconnected", (_, disconnected) =>
                  detachedDuringRead(pausedState.attachment.generation, maybeToken, disconnected),
                ),
                Effect.map((value) => ({
                  attachmentGeneration: pausedState.attachment.generation,
                  pauseGeneration: pausedState.pause.generation,
                  value,
                })),
              ),
            ),
          ),
        )
      })

    const children = Effect.fn("DebugAuthority.children")(function* (request: ChildrenRequest) {
      yield* Effect.annotateCurrentSpan({ "debugger.objectId": request.objectId })

      return yield* withLeaseActivity(
        request.lease,
        SubscriptionRef.get(states).pipe(
          Effect.flatMap((state) => pausedNow(state, request.lease)),
          Effect.flatMap((pausedState) =>
            pausedAt(pausedState.attachment, request.pauseGeneration).pipe(
              Effect.andThen(pausedState.attachment.session.children(request.objectId)),
              Effect.catchReason("InspectorError", "InspectorDisconnected", (_, disconnected) =>
                detachedDuringRead(pausedState.attachment.generation, request.lease, disconnected),
              ),
            ),
          ),
        ),
      )
    })

    yield* Effect.addFinalizer(() =>
      claimEnd(() => true, DebuggerDomain.DetachReason.cases.SessionClosed.make({})).pipe(
        Effect.flatMap(Option.match({ onNone: () => Effect.void, onSome: detached })),
      ),
    )

    return DebugAuthority.of({
      observations: SubscriptionRef.changes(states).pipe(
        Stream.changesWith((left, right) => left.revision === right.revision),
        Stream.map((state) => ({
          revision: ProjectionRevision.make(state.revision),
          value: { status: statusOf(authorityId, state), change: state.change },
        })),
      ),
      status: SubscriptionRef.get(states).pipe(Effect.map((state) => statusOf(authorityId, state))),
      changes: SubscriptionRef.changes(states).pipe(
        Stream.changesWith((left, right) => left.revision === right.revision),
        Stream.map((state) => ({ status: statusOf(authorityId, state), change: state.change })),
      ),
      acquire,
      renew,
      leaseActivity,
      bindStream,
      release,
      attach,
      detach,
      pause,
      resume,
      interrupt,
      setPauseOnDefects,
      setAgentControl,
      context: captured("context", (capture) => capture.context),
      spanStack: captured("spanStack", (capture) => capture.spanStack),
      fibers: captured("fibers", (capture) => capture.fibers),
      reveal: captured("reveal", (capture) => capture.reveal),
      children,
    })
  }),
)

export const debugAuthorityLayer = debugAuthorityWithoutDependenciesLayer.pipe(
  Layer.provide([currentSessionLayer, BunCrypto.layer]),
)
