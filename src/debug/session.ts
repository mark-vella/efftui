import * as Array from "effect/Array"
import * as Equivalence from "effect/Equivalence"
import * as Function from "effect/Function"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import * as Authority from "@efftui/debugger/DebugAuthority.ts"
import { Dialect } from "@efftui/debugger/InspectorClient.ts"
import { SourceLocation } from "@efftui/editor/SourceLocation.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"

import * as Problems from "./problem.ts"

export type Pause = typeof Pause.Type

export const Pause = Schema.Struct({ reason: Schema.String, location: SourceLocation.pipe(Schema.Option) })

const detachedStatus: Authority.DebuggerStatus = {
  state: Authority.DebuggerState.cases.Detached.make({}),
  attachmentGeneration: Authority.AttachmentGeneration.make(0),
  pauseGeneration: Authority.PauseGeneration.make(0),
  leaseGeneration: Option.some(Authority.LeaseGeneration.make(0)),
  authorityId: Option.none(),
  controller: Option.none(),
  agentControl: false,
  agentControlSetBy: Option.none(),
}

const debuggeeExited = {
  problem: Option.some(Problems.plainProblem("the debuggee disconnected")),
  remedy: "StartDebuggee" as const,
}

const solved = { problem: Option.none<Problems.Problem>() }

const unended = { agentEnded: Option.none<string>() }

const endedFor = (detached: { readonly holder: Authority.Consumer; readonly reason: Authority.DetachReason }) =>
  Function.pipe(
    detached,
    Option.liftPredicate((ended) => ended.holder.kind === "agent"),
    Option.map(
      (ended) =>
        `${Authority.consumerLabel(ended.holder)}'s debug session ended because ${Authority.describeDetachReason(ended.reason)}`,
    ),
  )

/** What a change of the debugger tells the session besides the new status. */
export const changedBy = Authority.DebuggerChange.match({
  Started: () => ({}),
  LeaseAcquired: () => unended,
  LeaseEnded: () => solved,
  Attaching: () => unended,
  Attached: () => ({ ...solved, ...unended }),
  AttachFailed: () => ({}),
  Paused: () => solved,
  Resumed: () => solved,
  Detached: (detached) =>
    Authority.DetachReason.guards.DebuggeeExited(detached.reason)
      ? { ...debuggeeExited, ...unended }
      : { ...solved, agentEnded: endedFor(detached) },
  PauseOnDefectsSet: () => ({}),
  AgentControlSet: () => ({}),
})

const isThisTui = (consumer: Authority.Consumer) =>
  Authority.consumerLabel(consumer) === Authority.consumerLabel(tuiConsumer)

export const LeaseReceipt = Schema.Struct({
  authorityId: Authority.AuthorityId.pipe(Schema.Option),
  leaseGeneration: Authority.LeaseGeneration,
})

const AgentControlReceipt = Schema.Struct({
  authorityId: Authority.AuthorityId.pipe(Schema.Option),
  enabled: Schema.Boolean,
})

const sameAuthority = Option.makeEquivalence(Equivalence.strictEqual<Authority.AuthorityId>())

export type SessionView = typeof SessionView.Type

export const SessionView = Schema.TaggedUnion({
  Detached: { agentEnded: Schema.String.pipe(Schema.Option) },
  Attaching: { url: Schema.String },
  Attached: {
    dialect: Dialect.pipe(Schema.Option),
    pause: Pause.pipe(Schema.Option),
    problem: Problems.Problem.pipe(Schema.Option),
  },
  Detaching: {},
  Failed: { problem: Schema.String.pipe(Schema.Option), remedy: Problems.Remedy },
})

export type SessionPhase = typeof SessionPhase.Type

/** The debugger command this TUI waits for. `ready` waits for none. */
export const SessionPhase = Schema.Literals([
  "ready",
  "attaching",
  "detaching",
  "pausing",
  "resuming",
  "settingAgentControl",
])

export type SessionState = typeof SessionState.Type

export const SessionState = Schema.Struct({
  phase: SessionPhase,
  url: Schema.String,
  status: Authority.DebuggerStatus,
  problem: Problems.Problem.pipe(Schema.Option),
  remedy: Problems.Remedy,
  agentEnded: Schema.String.pipe(Schema.Option),
  ownLease: LeaseReceipt.pipe(Schema.Option),
  ownAgentControl: AgentControlReceipt.pipe(Schema.Option),
})

export const initialSession: SessionState = {
  phase: "ready",
  url: "",
  status: detachedStatus,
  problem: Option.none(),
  remedy: "StartDebuggee",
  agentEnded: Option.none(),
  ownLease: Option.none(),
  ownAgentControl: Option.none(),
}

const authorityView = (session: SessionState): SessionView =>
  Authority.DebuggerState.match(session.status.state, {
    Detached: () =>
      Option.match(session.problem, {
        onNone: () => SessionView.cases.Detached.make({ agentEnded: session.agentEnded }),
        onSome: () =>
          SessionView.cases.Failed.make({ problem: Problems.problemText(session.problem), remedy: session.remedy }),
      }),
    Attaching: (attaching) => SessionView.cases.Attaching.make({ url: attaching.url }),
    Running: (running) =>
      SessionView.cases.Attached.make({
        dialect: Option.some(running.dialect),
        pause: Option.none(),
        problem: session.problem,
      }),
    Paused: (paused) =>
      SessionView.cases.Attached.make({
        dialect: Option.some(paused.dialect),
        pause: Option.some({ reason: paused.reason, location: paused.location }),
        problem: session.problem,
      }),
  })

export const sessionView = (session: SessionState): SessionView =>
  Match.value(session.phase).pipe(
    Match.when("attaching", () => SessionView.cases.Attaching.make({ url: session.url })),
    Match.when("detaching", () => SessionView.cases.Detaching.make({})),
    Match.whenOr("ready", "pausing", "resuming", "settingAgentControl", () => authorityView(session)),
    Match.exhaustive,
  )

export type ForeignClaim = typeof ForeignClaim.Type

/** A debugger claim by a `tui` consumer that is not this TUI: another label, or this label but not this TUI's act. */
export const ForeignClaim = Schema.TaggedUnion({
  Lease: { claimant: Authority.Consumer, ownLabel: Schema.Boolean },
  AgentControl: { claimant: Authority.Consumer, ownLabel: Schema.Boolean, enabled: Schema.Boolean },
})

const holdsCurrentLease = (maybeOwnLease: Option.Option<typeof LeaseReceipt.Type>, status: Authority.DebuggerStatus) =>
  Option.match(status.leaseGeneration, {
    onNone: () => true,
    onSome: (generation) =>
      Option.exists(
        maybeOwnLease,
        (own) => own.leaseGeneration === generation && sameAuthority(own.authorityId, status.authorityId),
      ),
  })

const setCurrentAgentControl = (
  maybeOwnAgentControl: Option.Option<typeof AgentControlReceipt.Type>,
  status: Authority.DebuggerStatus,
) =>
  Option.exists(
    maybeOwnAgentControl,
    (own) => own.enabled === status.agentControl && sameAuthority(own.authorityId, status.authorityId),
  )

const foreignLease = (session: SessionState) => {
  const settling = session.phase === "attaching" || session.phase === "detaching"

  return session.status.controller.pipe(
    Option.map((controller) => ({ claimant: controller.consumer, ownLabel: isThisTui(controller.consumer) })),
    Option.filter((claim) => {
      const own = claim.ownLabel && holdsCurrentLease(session.ownLease, session.status)

      return claim.claimant.kind === "tui" && !own && !settling
    }),
    Option.map((claim) => ForeignClaim.cases.Lease.make(claim)),
  )
}

const foreignAgentControl = (session: SessionState) =>
  session.status.agentControlSetBy.pipe(
    Option.map((setter) => ({ claimant: setter, ownLabel: isThisTui(setter) })),
    Option.filter((claim) => {
      const own = claim.ownLabel && setCurrentAgentControl(session.ownAgentControl, session.status)

      return claim.claimant.kind === "tui" && !own && session.phase !== "settingAgentControl"
    }),
    Option.map((claim) => ForeignClaim.cases.AgentControl.make({ ...claim, enabled: session.status.agentControl })),
  )

export const foreignClaims = (session: SessionState): ReadonlyArray<ForeignClaim> =>
  Array.getSomes([foreignLease(session), foreignAgentControl(session)])

export const heldElsewhere = (session: SessionState) =>
  Option.exists(session.status.controller, (controller) => controller.consumer.kind === "agent") ||
  Option.isSome(foreignLease(session))
