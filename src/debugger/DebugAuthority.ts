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
import { DebuggeeState } from "./EffectDebugger.ts"
import type {
  DebuggerAlreadyAttached,
  DebuggerError,
  DebugSession,
  FiberId,
  FiberInfo,
  FiberNotFound,
  InstrumentationConflict,
  PauseReveal,
  RemoteObjectId,
  SpanFrame,
  Variable,
} from "./EffectDebugger.ts"
import type { Dialect, InspectorError, InspectorTimedOut, InspectorUrl } from "./InspectorClient.ts"
import {
  AgentControlDisabled,
  AttachmentGeneration,
  AuthorityId,
  CommandBusy,
  consumerLabel,
  DebuggerChange,
  DebuggerState,
  DetachReason,
  LeaseGeneration,
  LeaseHeld,
  LeaseNotHeld,
  LeaseToken,
  NotAttached,
  NotPaused,
  OutcomeUnknown,
  PauseGeneration,
  StaleState,
} from "./domain.ts"
import type { Consumer, DebuggerCommand, DebuggerStatus, DebuggerUpdate, LeaseEnd } from "./domain.ts"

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
  readonly consumer: Consumer
  readonly lease: Option.Option<LeaseToken>
  readonly url: InspectorUrl
}

/** `leaseGeneration` and `authorityId` are absent when a session that predates them answered. */
export type Leased = {
  readonly lease: LeaseToken
  readonly leaseGeneration: Option.Option<LeaseGeneration>
  readonly authorityId: Option.Option<AuthorityId>
}

export type Attached = Leased & {
  readonly attachmentGeneration: AttachmentGeneration
  readonly dialect: Dialect
  /** Whether an earlier holder that never detached left pause-on-defects armed; attaching disarms it either way. */
  readonly foundPauseOnDefects: boolean
}

export type CommandRequest = {
  readonly lease: Option.Option<LeaseToken>
  readonly attachmentGeneration: AttachmentGeneration
}

export type InterruptRequest = CommandRequest & {
  readonly pauseGeneration: PauseGeneration
  readonly fiberId: FiberId
}

export type PauseOnDefectsRequest = CommandRequest & { readonly enabled: boolean }

export type ChildrenRequest = {
  readonly lease: Option.Option<LeaseToken>
  readonly pauseGeneration: PauseGeneration
  readonly objectId: RemoteObjectId
}

export type Captured<A> = {
  readonly attachmentGeneration: AttachmentGeneration
  readonly pauseGeneration: PauseGeneration
  readonly value: A
}

type CommandFailure = NotAttached | LeaseHeld | StaleState | CommandBusy | OutcomeUnknown

type ReadFailure = NotAttached | NotPaused | DebuggerError | SessionRequestFailed

type CapturedRead<A> = (lease: Option.Option<LeaseToken>) => Effect.Effect<Captured<A>, ReadFailure>

type Lease = {
  readonly token: LeaseToken
  readonly generation: LeaseGeneration
  readonly consumer: Consumer
  readonly lastSeen: DateTime.Utc
  readonly inFlight: number
  readonly streamBound: boolean
  readonly initialBindingDeadline: Option.Option<DateTime.Utc>
}

type Capture = {
  readonly context: Deferred.Deferred<ReadonlyArray<Variable>, DebuggerError>
  readonly spanStack: Deferred.Deferred<ReadonlyArray<SpanFrame>, DebuggerError>
  readonly fibers: Deferred.Deferred<ReadonlyArray<FiberInfo>, DebuggerError>
  readonly reveal: Deferred.Deferred<PauseReveal, DebuggerError>
}

type Pause = {
  readonly generation: PauseGeneration
  readonly reason: string
  readonly location: Option.Option<SourceLocation>
  readonly capture: Capture
}

type Attachment = {
  readonly generation: AttachmentGeneration
  readonly url: InspectorUrl
  readonly session: DebugSession
  readonly scope: Scope.Closeable
  readonly pauseOnDefects: boolean
  readonly pause: Option.Option<Pause>
}

type Control = Data.TaggedEnum<{
  Free: {}
  Leased: { readonly lease: Lease }
  Attaching: { readonly lease: Lease; readonly url: InspectorUrl; readonly acquired: boolean }
  Attached: { readonly lease: Lease; readonly attachment: Attachment }
  Detaching: { readonly attachment: Attachment }
}>

const Control = Data.taggedEnum<Control>()

type State = {
  readonly control: Control
  readonly agentControl: boolean
  readonly agentControlSetBy: Option.Option<Consumer>
  readonly attachments: number
  readonly pauses: number
  readonly leases: number
  readonly ended: ReadonlyArray<{ readonly token: LeaseToken; readonly end: LeaseEnd }>
  readonly revision: number
  readonly change: DebuggerChange
}

type Started = {
  readonly lease: Lease
  readonly acquired: boolean
  readonly previous: Option.Option<Attachment>
}

type IdleBound = { readonly after: Duration.Duration; readonly reason: DetachReason }

type Ending = {
  readonly holder: Consumer
  readonly reason: DetachReason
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
  change: DebuggerChange.cases.Started.make({}),
}

const changed = (state: State, change: DebuggerChange): State => ({
  ...state,
  revision: state.revision + 1,
  change,
})

const leaseOf = Control.$match({
  Free: () => Option.none<Lease>(),
  Leased: ({ lease }) => Option.some(lease),
  Attaching: ({ lease }) => Option.some(lease),
  Attached: ({ lease }) => Option.some(lease),
  Detaching: () => Option.none<Lease>(),
})

const withLease = (control: Control, f: (lease: Lease) => Lease): Control =>
  Control.$match(control, {
    Free: () => control,
    Leased: ({ lease }) => Control.Leased({ lease: f(lease) }),
    Attaching: (attaching) => Control.Attaching({ ...attaching, lease: f(attaching.lease) }),
    Attached: ({ lease, attachment }) => Control.Attached({ lease: f(lease), attachment }),
    Detaching: () => control,
  })

const withAttachment = (state: State, generation: AttachmentGeneration, f: (attachment: Attachment) => Attachment) =>
  Control.$match(state.control, {
    Attached: ({ lease, attachment }) =>
      attachment.generation === generation
        ? Option.some(Control.Attached({ lease, attachment: f(attachment) }))
        : Option.none(),
    Free: () => Option.none<Control>(),
    Leased: () => Option.none<Control>(),
    Attaching: () => Option.none<Control>(),
    Detaching: () => Option.none<Control>(),
  })

const holds = (lease: Lease, token: Option.Option<LeaseToken>) => Option.contains(token, lease.token)

const endOf = (state: State, token: Option.Option<LeaseToken>) =>
  Option.flatMap(token, (held) =>
    Option.map(
      Array.findFirst(state.ended, (ended) => ended.token === held),
      ({ end }) => end,
    ),
  )

const leaseHeld = (state: State, token: Option.Option<LeaseToken>, { consumer, lastSeen }: Lease) =>
  LeaseHeld.make({ holder: consumer, lastSeen, lease: endOf(state, token) })

const attachedState = ({ url, session, pauseOnDefects, pause }: Attachment): DebuggerState =>
  Option.match(pause, {
    onNone: () => DebuggerState.cases.Running.make({ url: url.href, dialect: session.dialect, pauseOnDefects }),
    onSome: ({ reason, location }) =>
      DebuggerState.cases.Paused.make({ url: url.href, dialect: session.dialect, pauseOnDefects, reason, location }),
  })

const debuggerState = Control.$match({
  Free: () => DebuggerState.cases.Detached.make({}),
  Leased: () => DebuggerState.cases.Detached.make({}),
  Attaching: ({ url }) => DebuggerState.cases.Attaching.make({ url: url.href }),
  Attached: ({ attachment }) => attachedState(attachment),
  Detaching: ({ attachment }) => attachedState(attachment),
})

const statusOf = (authorityId: AuthorityId, state: State): DebuggerStatus => ({
  state: debuggerState(state.control),
  attachmentGeneration: AttachmentGeneration.make(state.attachments),
  pauseGeneration: PauseGeneration.make(state.pauses),
  leaseGeneration: Option.some(LeaseGeneration.make(state.leases)),
  authorityId: Option.some(authorityId),
  controller: Option.map(leaseOf(state.control), ({ consumer, lastSeen }) => ({ consumer, lastSeen })),
  agentControl: state.agentControl,
  agentControlSetBy: state.agentControlSetBy,
})

const remembered = (state: State, token: LeaseToken, end: LeaseEnd) =>
  Array.takeRight([...state.ended, { token, end }], rememberedEnds)

type Transition<A> = readonly [A, State]

const ending = (
  state: State,
  which: (lease: Lease, attachment: Option.Option<Attachment>) => boolean,
  reason: DetachReason,
  at: DateTime.Utc,
): Transition<Option.Option<Ending>> => {
  const unchanged: Transition<Option.Option<Ending>> = [Option.none(), state]

  const end = (lease: Lease, control: Control): State => ({
    ...state,
    control,
    ended: remembered(state, lease.token, { holder: lease.consumer, reason, at }),
  })

  const ended = (lease: Lease, attachment: Option.Option<Attachment>) =>
    Option.some({ holder: lease.consumer, reason, attachment })

  return Control.$match(state.control, {
    Leased: ({ lease }): Transition<Option.Option<Ending>> =>
      which(lease, Option.none())
        ? [
            ended(lease, Option.none()),
            changed(
              end(lease, Control.Free()),
              DebuggerChange.cases.LeaseEnded.make({ holder: lease.consumer, reason }),
            ),
          ]
        : unchanged,
    Attached: ({ lease, attachment }): Transition<Option.Option<Ending>> =>
      which(lease, Option.some(attachment))
        ? [ended(lease, Option.some(attachment)), end(lease, Control.Detaching({ attachment }))]
        : unchanged,
    Free: () => unchanged,
    Attaching: () => unchanged,
    Detaching: () => unchanged,
  })
}

const pausedNow = (state: State, token: Option.Option<LeaseToken>) =>
  Control.$match(state.control, {
    Attached: ({ attachment }) =>
      Option.match(attachment.pause, {
        onNone: () => Effect.fail(NotPaused.make({})),
        onSome: (pause) => Effect.succeed({ attachment, pause }),
      }),
    Free: () => Effect.fail(NotAttached.make({ lease: endOf(state, token) })),
    Leased: () => Effect.fail(NotAttached.make({ lease: endOf(state, token) })),
    Attaching: () => Effect.fail(NotAttached.make({ lease: endOf(state, token) })),
    Detaching: () => Effect.fail(NotAttached.make({ lease: endOf(state, token) })),
  })

const heldAttachment = (state: State, token: Option.Option<LeaseToken>) =>
  Control.$match(state.control, {
    Attached: ({ lease, attachment }) =>
      holds(lease, token) ? Effect.succeed({ lease, attachment }) : Effect.fail(leaseHeld(state, token, lease)),
    Attaching: (): Effect.Effect<never, CommandBusy> => Effect.fail(CommandBusy.make({})),
    Free: () => Effect.fail(NotAttached.make({ lease: endOf(state, token) })),
    Leased: () => Effect.fail(NotAttached.make({ lease: endOf(state, token) })),
    Detaching: () => Effect.fail(NotAttached.make({ lease: endOf(state, token) })),
  })

const heldLease = (state: State, token: Option.Option<LeaseToken>) => {
  const holding = (lease: Lease) => (holds(lease, token) ? Effect.void : Effect.fail(leaseHeld(state, token, lease)))

  return Control.$match(state.control, {
    Leased: ({ lease }) => holding(lease),
    Attached: ({ lease }) => holding(lease),
    Attaching: (): Effect.Effect<never, CommandBusy> => Effect.fail(CommandBusy.make({})),
    Free: () => Effect.fail(NotAttached.make({ lease: endOf(state, token) })),
    Detaching: () => Effect.fail(NotAttached.make({ lease: endOf(state, token) })),
  })
}

const currentGeneration = (attachment: Attachment, requested: AttachmentGeneration) =>
  attachment.generation === requested
    ? Effect.void
    : Effect.fail(StaleState.make({ generation: "attachment", requested, current: attachment.generation }))

const pausedAt = (attachment: Attachment, requested: PauseGeneration): Effect.Effect<void, NotPaused | StaleState> =>
  Option.match(attachment.pause, {
    onNone: () => Effect.fail(NotPaused.make({})),
    onSome: ({ generation }) =>
      generation === requested
        ? Effect.void
        : Effect.fail(StaleState.make({ generation: "pause", requested, current: generation })),
  })

const holderLog = (holder: Consumer) => ({ "debugger.consumer": consumerLabel(holder) })

const logLeaseEnd = DetachReason.match({
  DebuggeeExited: () => Effect.logInfo("Debugger lease ended because the debuggee exited"),
  HolderReleased: () => Effect.logInfo("Debugger lease ended because its holder released it"),
  HolderIdle: ({ idleTimeout }) =>
    Effect.logInfo("Debugger lease ended because its holder was idle").pipe(
      Effect.annotateLogs({ "debugger.idleTimeout": Duration.format(idleTimeout) }),
    ),
  HolderDisconnected: ({ grace }) =>
    Effect.logInfo("Debugger lease ended because its holder's event stream stayed closed").pipe(
      Effect.annotateLogs({ "debugger.reconnectGrace": Duration.format(grace) }),
    ),
  AgentControlRevoked: () => Effect.logInfo("Debugger lease ended because agent control was turned off"),
  SessionClosed: () => Effect.logInfo("Debugger lease ended because the session closed"),
})

const logDetach = DetachReason.match({
  DebuggeeExited: () => Effect.logInfo("Debugger detached because the debuggee exited"),
  HolderReleased: () => Effect.logInfo("Debugger detached because its holder released it"),
  HolderIdle: ({ idleTimeout }) =>
    Effect.logInfo("Debugger detached because its holder was idle").pipe(
      Effect.annotateLogs({ "debugger.idleTimeout": Duration.format(idleTimeout) }),
    ),
  HolderDisconnected: ({ grace }) =>
    Effect.logInfo("Debugger detached because its holder's event stream stayed closed").pipe(
      Effect.annotateLogs({ "debugger.reconnectGrace": Duration.format(grace) }),
    ),
  AgentControlRevoked: () => Effect.logInfo("Debugger detached because agent control was turned off"),
  SessionClosed: () => Effect.logInfo("Debugger detached because the session closed"),
})

const logChange = DebuggerChange.match({
  Started: () => Effect.void,
  LeaseAcquired: ({ holder }) => Effect.logInfo("Debugger lease acquired").pipe(Effect.annotateLogs(holderLog(holder))),
  LeaseEnded: ({ holder, reason }) => logLeaseEnd(reason).pipe(Effect.annotateLogs(holderLog(holder))),
  Attaching: ({ holder }) => Effect.logInfo("Debugger attaching").pipe(Effect.annotateLogs(holderLog(holder))),
  Attached: ({ holder, foundPauseOnDefects }) =>
    (foundPauseOnDefects
      ? Effect.logWarning("Debugger attached and disarmed pause-on-defects that an earlier holder left armed")
      : Effect.logInfo("Debugger attached")
    ).pipe(Effect.annotateLogs(holderLog(holder))),
  AttachFailed: ({ holder }) => Effect.logInfo("Debugger attach failed").pipe(Effect.annotateLogs(holderLog(holder))),
  Paused: () => Effect.void,
  Resumed: () => Effect.void,
  Detached: ({ holder, reason }) => logDetach(reason).pipe(Effect.annotateLogs(holderLog(holder))),
  PauseOnDefectsSet: ({ holder, enabled }) =>
    Effect.logInfo(enabled ? "Debugger pause-on-defects turned on" : "Debugger pause-on-defects turned off").pipe(
      Effect.annotateLogs(holderLog(holder)),
    ),
  AgentControlSet: ({ by, enabled }) =>
    Effect.logInfo(enabled ? "Agent debugger control turned on" : "Agent debugger control turned off").pipe(
      Effect.annotateLogs(holderLog(by)),
    ),
})

const outcomeUnknown =
  (command: DebuggerCommand) =>
  ({ timeout }: InspectorTimedOut) =>
    Effect.fail(OutcomeUnknown.make({ command, timeout }))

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

const reconcile = (session: DebugSession) =>
  session.pauseOnDefects.pipe(Effect.tap((found) => (found ? session.setPauseOnDefects(false) : Effect.void)))

const startAttaching = (
  state: State,
  request: AttachRequest,
  admitted: Omit<Lease, "generation">,
): Transition<Result.Result<Started, LeaseHeld | AgentControlDisabled | CommandBusy>> => {
  const attaching = (
    lease: Lease,
    isNew: boolean,
    previous: Option.Option<Attachment>,
  ): Transition<Result.Result<Started>> =>
    [
      Result.succeed({ lease, acquired: isNew, previous }),
      changed(
        {
          ...state,
          control: Control.Attaching({ lease, url: request.url, acquired: isNew }),
          leases: lease.generation,
        },
        DebuggerChange.cases.Attaching.make({ holder: lease.consumer }),
      ),
    ] as const

  return Control.$match(state.control, {
    Free: () =>
      request.consumer.kind === "agent" && !state.agentControl
        ? ([Result.fail(AgentControlDisabled.make({})), state] as const)
        : attaching({ ...admitted, generation: LeaseGeneration.make(state.leases + 1) }, true, Option.none()),
    Leased: ({ lease }) =>
      holds(lease, request.lease)
        ? attaching(lease, false, Option.none())
        : ([Result.fail(leaseHeld(state, request.lease, lease)), state] as const),
    Attached: ({ lease, attachment }) =>
      holds(lease, request.lease)
        ? attaching(lease, false, Option.some(attachment))
        : ([Result.fail(leaseHeld(state, request.lease, lease)), state] as const),
    Attaching: ({ lease }) => [Result.fail(leaseHeld(state, request.lease, lease)), state] as const,
    Detaching: () => [Result.fail(CommandBusy.make({})), state] as const,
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
    readonly observations: Stream.Stream<Projection<DebuggerUpdate>>
    readonly status: Effect.Effect<DebuggerStatus>
    /** The current status with the change that produced it, then each later change. */
    readonly changes: Stream.Stream<DebuggerUpdate>
    readonly acquire: (
      consumer: Consumer,
    ) => Effect.Effect<Leased, LeaseHeld | AgentControlDisabled | CommandBusy | SessionRequestFailed>
    /**
     * Holder activity until the caller's scope closes: the holder cannot go idle meanwhile, and its idle period starts
     * at the close. Absent or non-holder tokens change nothing.
     */
    readonly leaseActivity: (lease: Option.Option<LeaseToken>) => Effect.Effect<void, never, Scope.Scope>
    /**
     * `leaseActivity` for the holder's event stream. It binds a TUI holder to its streams for the rest of its lease: the
     * holder ends once nothing it sent has been in flight for `TuiReconnectGrace`. Other holders are unaffected.
     */
    readonly bindStream: (lease: Option.Option<LeaseToken>) => Effect.Effect<void, never, Scope.Scope>
    readonly renew: (
      lease: Option.Option<LeaseToken>,
    ) => Effect.Effect<void, LeaseHeld | LeaseNotHeld | SessionRequestFailed>
    readonly release: (
      lease: Option.Option<LeaseToken>,
    ) => Effect.Effect<void, LeaseHeld | LeaseNotHeld | CommandBusy | SessionRequestFailed>
    /**
     * Attaching while the lease already holds an attachment replaces it. Only the connect can be interrupted, even
     * under an uninterruptible caller, so the caller can record the outcome without a gap.
     */
    readonly attach: (
      request: AttachRequest,
    ) => Effect.Effect<
      Attached,
      | LeaseHeld
      | AgentControlDisabled
      | CommandBusy
      | DebuggerError
      | InstrumentationConflict
      | DebuggerAlreadyAttached
      | SessionRequestFailed
    >
    /** Ends the lease and whatever it holds attached. */
    readonly detach: (
      lease: Option.Option<LeaseToken>,
    ) => Effect.Effect<void, NotAttached | LeaseHeld | CommandBusy | SessionRequestFailed>
    readonly pause: (
      request: CommandRequest,
    ) => Effect.Effect<void, CommandFailure | InspectorError | SessionRequestFailed>
    readonly resume: (
      request: CommandRequest,
    ) => Effect.Effect<void, CommandFailure | InspectorError | SessionRequestFailed>
    readonly interrupt: (
      request: InterruptRequest,
    ) => Effect.Effect<void, CommandFailure | NotPaused | DebuggerError | FiberNotFound | SessionRequestFailed>
    readonly setPauseOnDefects: (
      request: PauseOnDefectsRequest,
    ) => Effect.Effect<void, CommandFailure | DebuggerError | SessionRequestFailed>
    readonly setAgentControl: (request: {
      readonly enabled: boolean
      readonly by: Consumer
    }) => Effect.Effect<void, SessionRequestFailed>
    readonly context: CapturedRead<ReadonlyArray<Variable>>
    readonly spanStack: CapturedRead<ReadonlyArray<SpanFrame>>
    readonly fibers: CapturedRead<ReadonlyArray<FiberInfo>>
    readonly reveal: CapturedRead<PauseReveal>
    readonly children: (
      request: ChildrenRequest,
    ) => Effect.Effect<
      ReadonlyArray<Variable>,
      NotAttached | NotPaused | StaleState | InspectorError | SessionRequestFailed
    >
  }
>()("@markvella/efftui/debugger/DebugAuthority") {}

export const debugAuthorityWithoutDependenciesLayer = Layer.effect(
  DebugAuthority,
  Effect.gen(function* () {
    const current = yield* CurrentSession
    const random = yield* SecureRandom.SecureRandom
    const authorityId = yield* random.uuidV4().pipe(Effect.map((uuid) => AuthorityId.make(uuid)))
    const idleTimeout = yield* AgentIdleTimeout
    const reconnectGrace = yield* TuiReconnectGrace
    const initialBindingTimeout = yield* TuiInitialBindingTimeout
    const lifetime = yield* Effect.scope
    const states = yield* SubscriptionRef.make(initialState)
    const commands = yield* Semaphore.make(1)

    const commit = <A>(f: (state: State) => readonly [A, State]) =>
      SubscriptionRef.modify(states, (state) => {
        const [result, next] = f(state)
        const change = next.revision === state.revision ? Option.none<DebuggerChange>() : Option.some(next.change)

        return [[result, change] as const, next]
      }).pipe(
        Effect.tap(([, change]) => Option.match(change, { onNone: () => Effect.void, onSome: logChange })),
        Effect.map(([result]) => result),
      )

    const commitResult = <A, E>(f: (state: State) => readonly [Result.Result<A, E>, State]) =>
      commit(f).pipe(Effect.flatMap(Effect.fromResult))

    const mintToken = random
      .randomBytes(tokenBytes)
      .pipe(Effect.map((bytes) => LeaseToken.make(Base64Url.encode(bytes))))

    const begin = (token: Option.Option<LeaseToken>, bindsStream: boolean) =>
      DateTime.now.pipe(
        Effect.flatMap((at) =>
          commit((state) =>
            leaseOf(state.control).pipe(
              Option.filter((lease) => holds(lease, token) && !initiallyExpired(lease, at)),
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

    const end = (token: Option.Option<LeaseToken>) =>
      DateTime.now.pipe(
        Effect.flatMap((lastSeen) =>
          commit((state) => [
            undefined,
            {
              ...state,
              control: withLease(state.control, (lease) =>
                holds(lease, token) ? { ...lease, inFlight: lease.inFlight - 1, lastSeen } : lease,
              ),
            },
          ]),
        ),
      )

    const endIfHeld = (token: Option.Option<LeaseToken>) => (held: Option.Option<unknown>) =>
      Option.isSome(held) ? end(token) : Effect.void

    const leaseActivity = Effect.fn("DebugAuthority.leaseActivity")(function* (token: Option.Option<LeaseToken>) {
      yield* Effect.acquireRelease(begin(token, false), endIfHeld(token))
    })

    const withLeaseActivity = <A, E, R>(token: Option.Option<LeaseToken>, effect: Effect.Effect<A, E, R>) =>
      Effect.acquireUseRelease(begin(token, false), () => effect, endIfHeld(token))

    const detached = ({ holder, reason, attachment }: Ending) =>
      Option.match(attachment, {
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
                        DebuggerChange.cases.Detached.make({ holder, reason }),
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

    const claimEnd = (which: (lease: Lease, attachment: Option.Option<Attachment>) => boolean, reason: DetachReason) =>
      DateTime.now.pipe(Effect.flatMap((at) => commit((state) => ending(state, which, reason, at))))

    const detachedAfterCommand = (ended: Ending) => commands.withPermits(1)(detached(ended))

    const endLease = (which: (lease: Lease, attachment: Option.Option<Attachment>) => boolean, reason: DetachReason) =>
      detachClaimed(claimEnd(which, reason), detachedAfterCommand)

    const idleBoundOf = (lease: Lease): Option.Option<IdleBound> => {
      if (lease.consumer.kind === "agent") {
        return Option.some({ after: idleTimeout, reason: DetachReason.cases.HolderIdle.make({ idleTimeout }) })
      }

      return lease.streamBound
        ? Option.some({
            after: reconnectGrace,
            reason: DetachReason.cases.HolderDisconnected.make({ grace: reconnectGrace }),
          })
        : Option.none()
    }

    const watchIdle = Effect.fnUntraced(function* (token: LeaseToken, { after, reason }: IdleBound) {
      while (true) {
        const now = yield* DateTime.now
        const { control } = yield* SubscriptionRef.get(states)

        const deadline = leaseOf(control).pipe(
          Option.filter((lease) => lease.token === token),
          Option.map((lease) =>
            DateTime.addDuration(lease.inFlight > 0 || Control.$is("Attaching")(control) ? now : lease.lastSeen, after),
          ),
        )

        if (Option.isNone(deadline)) {
          return
        }

        if (DateTime.isLessThanOrEqualTo(deadline.value, now)) {
          yield* endLease(
            (lease) =>
              lease.token === token &&
              lease.inFlight === 0 &&
              Duration.isGreaterThanOrEqualTo(DateTime.distance(lease.lastSeen, now), after),
            reason,
          )
        } else {
          yield* sleepUntil(deadline.value)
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
                DetachReason.cases.HolderDisconnected.make({ grace: initialBindingTimeout }),
              ),
            ),
            Effect.forkIn(lifetime),
            Effect.asVoid,
          ),
      })

    const initialDeadline = Effect.fnUntraced(function* (consumer: Consumer, admittedAt: DateTime.Utc) {
      const remote = yield* RemoteLeaseAdmission

      return remote && consumer.kind === "tui"
        ? admittedAt.pipe(DateTime.addDuration(initialBindingTimeout), Option.some)
        : Option.none<DateTime.Utc>()
    })

    const watchAdmitted = (lease: Lease) => watchInitialBinding(lease).pipe(Effect.andThen(watchIdleIfBounded(lease)))

    const bindStream = Effect.fn("DebugAuthority.bindStream")(function* (token: Option.Option<LeaseToken>) {
      yield* Effect.acquireRelease(
        begin(token, true).pipe(
          Effect.tap(
            Option.match({
              onNone: () => Effect.void,
              onSome: ({ lease, newlyBound }) => (newlyBound ? watchIdleIfBounded(lease) : Effect.void),
            }),
          ),
        ),
        endIfHeld(token),
      )
    })

    const startCapture = (session: DebugSession, capture: Capture) =>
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
      location: Option.Option<SourceLocation>,
    ) {
      const capture: Capture = {
        context: yield* Deferred.make<ReadonlyArray<Variable>, DebuggerError>(),
        spanStack: yield* Deferred.make<ReadonlyArray<SpanFrame>, DebuggerError>(),
        fibers: yield* Deferred.make<ReadonlyArray<FiberInfo>, DebuggerError>(),
        reveal: yield* Deferred.make<PauseReveal, DebuggerError>(),
      }

      yield* commit((state) => {
        const generation = PauseGeneration.make(state.pauses + 1)

        return Option.match(
          withAttachment(state, attachment.generation, (attached) => ({
            ...attached,
            pause: Option.some({ generation, reason, location, capture }),
          })),
          {
            onNone: () => [false, state] as const,
            onSome: (control) =>
              [
                true,
                changed({ ...state, control, pauses: state.pauses + 1 }, DebuggerChange.cases.Paused.make({})),
              ] as const,
          },
        )
      }).pipe(
        Effect.flatMap((recorded) => (recorded ? startCapture(attachment.session, capture) : Effect.void)),
        Effect.uninterruptible,
      )
    })

    const recaptureFibers = Effect.fnUntraced(function* (attachment: Attachment, generation: PauseGeneration) {
      const fibers = yield* Deferred.make<ReadonlyArray<FiberInfo>, DebuggerError>()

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
                ? ([undefined, changed({ ...state, control }, DebuggerChange.cases.Resumed.make({}))] as const)
                : ([undefined, state] as const),
          },
        ),
      )

    const watch = (attachment: Attachment) =>
      attachment.session.state.pipe(
        Stream.runForEach(
          DebuggeeState.$match({
            Running: () => resumed(attachment),
            Paused: ({ reason, location }) => paused(attachment, reason, location),
            Detached: () => Effect.void,
          }),
        ),
        Effect.andThen(
          endLease(
            (_lease, attached) => Option.exists(attached, ({ generation }) => generation === attachment.generation),
            DetachReason.cases.DebuggeeExited.make({}),
          ).pipe(Effect.forkIn(lifetime)),
        ),
      )

    const command = <A, E>(
      request: CommandRequest,
      run: (attachment: Attachment, lease: Lease) => Effect.Effect<A, E>,
    ) => {
      const check = SubscriptionRef.get(states).pipe(
        Effect.flatMap((state) => heldAttachment(state, request.lease)),
        Effect.tap(({ attachment }) => currentGeneration(attachment, request.attachmentGeneration)),
      )

      return withLeaseActivity(
        request.lease,
        check.pipe(
          Effect.andThen(
            commands.withPermitsIfAvailable(1)(
              check.pipe(Effect.flatMap(({ attachment, lease }) => run(attachment, lease))),
            ),
          ),
          Effect.flatMap((outcome) => Effect.fromOption(outcome, () => CommandBusy.make({}))),
        ),
      )
    }

    const acquire = Effect.fn("DebugAuthority.acquire")(function* (consumer: Consumer) {
      yield* Effect.annotateCurrentSpan(holderLog(consumer))
      const token = yield* mintToken
      const lastSeen = yield* DateTime.now
      const initialBindingDeadline = yield* initialDeadline(consumer, lastSeen)

      const lease = yield* commitResult<Lease, LeaseHeld | AgentControlDisabled | CommandBusy>((state) => {
        const acquired: Lease = {
          token,
          generation: LeaseGeneration.make(state.leases + 1),
          consumer,
          lastSeen,
          inFlight: 0,
          streamBound: false,
          initialBindingDeadline,
        }

        if (consumer.kind === "agent" && !state.agentControl) {
          return [Result.fail(AgentControlDisabled.make({})), state] as const
        }

        return Control.$match(state.control, {
          Free: () =>
            [
              Result.succeed(acquired),
              changed(
                { ...state, control: Control.Leased({ lease: acquired }), leases: acquired.generation },
                DebuggerChange.cases.LeaseAcquired.make({ holder: consumer }),
              ),
            ] as const,
          Leased: ({ lease: held }) => [Result.fail(leaseHeld(state, Option.none(), held)), state] as const,
          Attaching: ({ lease: held }) => [Result.fail(leaseHeld(state, Option.none(), held)), state] as const,
          Attached: ({ lease: held }) => [Result.fail(leaseHeld(state, Option.none(), held)), state] as const,
          Detaching: () => [Result.fail(CommandBusy.make({})), state] as const,
        })
      }).pipe(Effect.tap(watchAdmitted), Effect.uninterruptible)

      return {
        lease: lease.token,
        leaseGeneration: Option.some(lease.generation),
        authorityId: Option.some(authorityId),
      } satisfies Leased
    })

    const renew = Effect.fn("DebugAuthority.renew")(function* (token: Option.Option<LeaseToken>) {
      const lastSeen = yield* DateTime.now

      return yield* commitResult<void, LeaseHeld | LeaseNotHeld>((state) =>
        Option.match(leaseOf(state.control), {
          onNone: () => [Result.fail(LeaseNotHeld.make({ lease: endOf(state, token) })), state] as const,
          onSome: (lease) =>
            holds(lease, token)
              ? ([
                  Result.succeed(undefined),
                  { ...state, control: withLease(state.control, (held) => ({ ...held, lastSeen })) },
                ] as const)
              : ([Result.fail(leaseHeld(state, token, lease)), state] as const),
        }),
      )
    })

    const release = Effect.fn("DebugAuthority.release")(function* (token: Option.Option<LeaseToken>) {
      const state = yield* SubscriptionRef.get(states)

      yield* Control.$match(state.control, {
        Attaching: ({ lease }) =>
          holds(lease, token) ? Effect.fail(CommandBusy.make({})) : Effect.fail(leaseHeld(state, token, lease)),
        Leased: ({ lease }) => (holds(lease, token) ? Effect.void : Effect.fail(leaseHeld(state, token, lease))),
        Attached: ({ lease }) => (holds(lease, token) ? Effect.void : Effect.fail(leaseHeld(state, token, lease))),
        Free: () => Effect.fail(LeaseNotHeld.make({ lease: endOf(state, token) })),
        Detaching: () => Effect.fail(LeaseNotHeld.make({ lease: endOf(state, token) })),
      })

      yield* endLease((lease) => holds(lease, token), DetachReason.cases.HolderReleased.make({}))
    })

    const connect = (url: InspectorUrl) =>
      current
        .attach(url)
        .pipe(
          Effect.flatMap((session) =>
            reconcile(session).pipe(Effect.map((foundPauseOnDefects) => ({ session, foundPauseOnDefects }))),
          ),
        )

    const attachFailed = (token: LeaseToken) =>
      DateTime.now.pipe(
        Effect.flatMap((at) =>
          commit((state) => {
            if (!Control.$is("Attaching")(state.control) || state.control.lease.token !== token) {
              return [undefined, state] as const
            }

            const { lease, acquired } = state.control

            if (initiallyExpired(lease, at)) {
              const reason = DetachReason.cases.HolderDisconnected.make({ grace: initialBindingTimeout })

              return [
                undefined,
                changed(
                  {
                    ...state,
                    control: Control.Free(),
                    ended: remembered(state, token, { holder: lease.consumer, reason, at }),
                  },
                  DebuggerChange.cases.LeaseEnded.make({ holder: lease.consumer, reason }),
                ),
              ] as const
            }

            const keeps = !acquired && (lease.consumer.kind === "tui" || state.agentControl)

            return [
              undefined,
              changed(
                { ...state, control: keeps ? Control.Leased({ lease }) : Control.Free() },
                DebuggerChange.cases.AttachFailed.make({ holder: lease.consumer }),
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
            Effect.flatMap(({ control }) =>
              Option.exists(leaseOf(control), (held) => held.token === lease.token && !held.streamBound)
                ? Effect.interrupt
                : Effect.never,
            ),
          ),
      })

    const attached = (session: DebugSession, scope: Scope.Closeable, foundPauseOnDefects: boolean) =>
      DateTime.now.pipe(
        Effect.flatMap((at) =>
          commit((state): Transition<Option.Option<Result.Result<Attachment, AgentControlDisabled>>> => {
            if (!Control.$is("Attaching")(state.control) || initiallyExpired(state.control.lease, at)) {
              return [Option.none(), state]
            }

            const { lease, url } = state.control

            if (lease.consumer.kind === "agent" && !state.agentControl) {
              return [AgentControlDisabled.make({}).pipe(Result.fail, Option.some), state]
            }

            const attachment: Attachment = {
              generation: AttachmentGeneration.make(state.attachments + 1),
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
                DebuggerChange.cases.Attached.make({ holder: lease.consumer, foundPauseOnDefects }),
              ),
            ]
          }),
        ),
        Effect.flatMap((result) => Option.match(result, { onNone: () => Effect.interrupt, onSome: Effect.fromResult })),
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
      const initialBindingDeadline = yield* initialDeadline(request.consumer, lastSeen)

      const admitted = {
        token,
        consumer: request.consumer,
        lastSeen,
        inFlight: 0,
        streamBound: false,
        initialBindingDeadline,
      }

      yield* SubscriptionRef.get(states).pipe(
        Effect.flatMap((state) => Effect.fromResult(startAttaching(state, request, admitted)[0])),
      )

      const outcome = yield* commands.withPermitsIfAvailable(1)(attachHolding(request, admitted))

      return yield* Effect.fromOption(outcome, () => CommandBusy.make({}))
    })

    const detach = Effect.fn("DebugAuthority.detach")(function* (token: Option.Option<LeaseToken>) {
      const check = SubscriptionRef.get(states).pipe(Effect.flatMap((state) => heldLease(state, token)))

      yield* check

      const outcome = yield* commands.withPermitsIfAvailable(1)(
        check.pipe(
          Effect.andThen(
            detachClaimed(
              claimEnd((lease) => holds(lease, token), DetachReason.cases.HolderReleased.make({})),
              detached,
            ),
          ),
        ),
      )

      return yield* Effect.fromOption(outcome, () => CommandBusy.make({}))
    })

    const pause = Effect.fn("DebugAuthority.pause")(function* (request: CommandRequest) {
      return yield* command(request, ({ session }) =>
        session.pause.pipe(Effect.catchReason("InspectorError", "InspectorTimedOut", outcomeUnknown("pause"))),
      )
    })

    const resume = Effect.fn("DebugAuthority.resume")(function* (request: CommandRequest) {
      return yield* command(request, ({ session }) =>
        session.resume.pipe(Effect.catchReason("InspectorError", "InspectorTimedOut", outcomeUnknown("resume"))),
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
                        DebuggerChange.cases.PauseOnDefectsSet.make({ holder: lease.consumer, enabled }),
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

    const setAgentControl = Effect.fn("DebugAuthority.setAgentControl")(function* ({
      enabled,
      by,
    }: {
      readonly enabled: boolean
      readonly by: Consumer
    }) {
      yield* Effect.annotateCurrentSpan({ ...holderLog(by), "debugger.agentControl": enabled })

      const flagged = commit((state) =>
        state.agentControl === enabled
          ? [undefined, state]
          : [
              undefined,
              changed(
                { ...state, agentControl: enabled, agentControlSetBy: Option.some(by) },
                DebuggerChange.cases.AgentControlSet.make({ by, enabled }),
              ),
            ],
      )

      const revoked = enabled
        ? Effect.succeedNone
        : claimEnd((lease) => lease.consumer.kind === "agent", DetachReason.cases.AgentControlRevoked.make({}))

      yield* detachClaimed(flagged.pipe(Effect.andThen(revoked)), detachedAfterCommand)
    })

    const detachedDuringRead = (
      generation: AttachmentGeneration,
      token: Option.Option<LeaseToken>,
      disconnected: InspectorError,
    ) =>
      SubscriptionRef.changes(states).pipe(
        Stream.filter(
          ({ control }) => !(Control.$is("Attached")(control) && control.attachment.generation === generation),
        ),
        Stream.runHead,
        Effect.timeoutOption(detachGrace),
        Effect.flatMap((left): Effect.Effect<never, InspectorError | NotAttached> =>
          left.pipe(
            Option.flatten,
            Option.match({
              onNone: () => Effect.fail(disconnected),
              onSome: (state) => Effect.fail(NotAttached.make({ lease: endOf(state, token) })),
            }),
          ),
        ),
      )

    const captured = <A>(
      name: string,
      piece: (capture: Capture) => Deferred.Deferred<A, DebuggerError>,
    ): CapturedRead<A> =>
      Effect.fn(`DebugAuthority.${name}`)(function* (token: Option.Option<LeaseToken>) {
        return yield* withLeaseActivity(
          token,
          SubscriptionRef.get(states).pipe(
            Effect.flatMap((state) => pausedNow(state, token)),
            Effect.flatMap((pausedState) =>
              Deferred.await(piece(pausedState.pause.capture)).pipe(
                Effect.catchReason("InspectorError", "InspectorDisconnected", (_, disconnected) =>
                  detachedDuringRead(pausedState.attachment.generation, token, disconnected),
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
          Effect.flatMap(({ attachment }) =>
            pausedAt(attachment, request.pauseGeneration).pipe(
              Effect.andThen(attachment.session.children(request.objectId)),
              Effect.catchReason("InspectorError", "InspectorDisconnected", (_, disconnected) =>
                detachedDuringRead(attachment.generation, request.lease, disconnected),
              ),
            ),
          ),
        ),
      )
    })

    yield* Effect.addFinalizer(() =>
      claimEnd(() => true, DetachReason.cases.SessionClosed.make({})).pipe(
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
