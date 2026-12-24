import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { SourceLocation } from "@efftui/editor/SourceLocation.ts"
import { Consumer, consumerLabel } from "@efftui/session/consumer.ts"

export { Consumer, consumerLabel } from "@efftui/session/consumer.ts"

export const Dialect = Schema.Literals(["Cdp", "WebKit"])

export type Dialect = typeof Dialect.Type

export const LeaseToken = Schema.NonEmptyString.pipe(Schema.brand("LeaseToken"))

export type LeaseToken = typeof LeaseToken.Type

export const AttachmentGeneration = Schema.Int.pipe(Schema.brand("AttachmentGeneration"))

export type AttachmentGeneration = typeof AttachmentGeneration.Type

export const PauseGeneration = Schema.Int.pipe(Schema.brand("PauseGeneration"))

export type PauseGeneration = typeof PauseGeneration.Type

export const LeaseGeneration = Schema.Int.pipe(Schema.brand("LeaseGeneration"))

export type LeaseGeneration = typeof LeaseGeneration.Type

/** Names one debugger authority, so its generations are not mistaken for another session's. Public, not a secret. */
export const AuthorityId = Schema.NonEmptyString.pipe(Schema.brand("AuthorityId"))

export type AuthorityId = typeof AuthorityId.Type

export const DetachReason = Schema.TaggedUnion({
  DebuggeeExited: {},
  HolderReleased: {},
  HolderIdle: { idleTimeout: Schema.Duration },
  HolderDisconnected: { grace: Schema.Duration },
  AgentControlRevoked: {},
  SessionClosed: {},
})

export type DetachReason = typeof DetachReason.Type

export const describeDetachReason = DetachReason.match({
  DebuggeeExited: () => "the debuggee exited",
  HolderReleased: () => "its holder released it",
  HolderIdle: ({ idleTimeout }) => `its holder sent nothing for ${Duration.format(idleTimeout)}`,
  HolderDisconnected: ({ grace }) => `its holder's event stream stayed closed for ${Duration.format(grace)}`,
  AgentControlRevoked: () => "agent control was turned off",
  SessionClosed: () => "the session closed",
})

export const LeaseEnd = Schema.Struct({ holder: Consumer, reason: DetachReason, at: Schema.DateTimeUtc })

export type LeaseEnd = typeof LeaseEnd.Type

const endedBecause = Option.match({
  onNone: () => "",
  onSome: ({ reason }: LeaseEnd) => `: the lease ended because ${describeDetachReason(reason)}`,
})

export const DebuggerState = Schema.TaggedUnion({
  Detached: {},
  Attaching: { url: Schema.String },
  Running: { url: Schema.String, dialect: Dialect, pauseOnDefects: Schema.Boolean },
  Paused: {
    url: Schema.String,
    dialect: Dialect,
    pauseOnDefects: Schema.Boolean,
    reason: Schema.String,
    location: Schema.OptionFromNullOr(SourceLocation),
  },
})

export type DebuggerState = typeof DebuggerState.Type

export const Controller = Schema.Struct({ consumer: Consumer, lastSeen: Schema.DateTimeUtc })

/**
 * `attachmentGeneration`, `pauseGeneration` and `leaseGeneration` are those of the latest attach, pause and lease, 0
 * before the first, numbered by the authority `authorityId` names; `leaseGeneration` and `authorityId` are absent from
 * a session that predates them.
 * `agentControlSetBy` is the consumer whose call last changed `agentControl`, absent before the first change.
 */
export const DebuggerStatus = Schema.Struct({
  state: DebuggerState,
  attachmentGeneration: AttachmentGeneration,
  pauseGeneration: PauseGeneration,
  leaseGeneration: Schema.OptionFromOptionalKey(LeaseGeneration),
  authorityId: Schema.OptionFromOptionalKey(AuthorityId),
  controller: Schema.OptionFromNullOr(Controller),
  agentControl: Schema.Boolean,
  agentControlSetBy: Schema.OptionFromOptionalKey(Consumer),
})

export type DebuggerStatus = typeof DebuggerStatus.Type

export const DebuggerChange = Schema.TaggedUnion({
  Started: {},
  LeaseAcquired: { holder: Consumer },
  LeaseEnded: { holder: Consumer, reason: DetachReason },
  Attaching: { holder: Consumer },
  Attached: { holder: Consumer, foundPauseOnDefects: Schema.Boolean },
  AttachFailed: { holder: Consumer },
  Paused: {},
  Resumed: {},
  Detached: { holder: Consumer, reason: DetachReason },
  PauseOnDefectsSet: { holder: Consumer, enabled: Schema.Boolean },
  AgentControlSet: { by: Consumer, enabled: Schema.Boolean },
})

export type DebuggerChange = typeof DebuggerChange.Type

export const DebuggerUpdate = Schema.Struct({ status: DebuggerStatus, change: DebuggerChange })

export type DebuggerUpdate = typeof DebuggerUpdate.Type

export class NotAttached extends Schema.TaggedError<NotAttached, { readonly brand: unique symbol }>()("NotAttached", {
  lease: Schema.OptionFromNullOr(LeaseEnd),
}) {
  override get message() {
    return `no debug session is attached${endedBecause(this.lease)}`
  }
}

export class NotPaused extends Schema.TaggedError<NotPaused, { readonly brand: unique symbol }>()("NotPaused", {}) {
  override get message() {
    return "the debuggee is not paused; pause it before inspecting values or interrupting a fiber"
  }
}

export class LeaseHeld extends Schema.TaggedError<LeaseHeld, { readonly brand: unique symbol }>()("LeaseHeld", {
  holder: Consumer,
  lastSeen: Schema.DateTimeUtc,
  lease: Schema.OptionFromNullOr(LeaseEnd),
}) {
  override get message() {
    return `${consumerLabel(this.holder)} holds the debugger (last seen ${DateTime.formatIso(this.lastSeen)})${endedBecause(this.lease)}`
  }
}

export class LeaseNotHeld extends Schema.TaggedError<LeaseNotHeld, { readonly brand: unique symbol }>()(
  "LeaseNotHeld",
  {
    lease: Schema.OptionFromNullOr(LeaseEnd),
  },
) {
  override get message() {
    return `no debugger lease is currently held${endedBecause(this.lease)}; acquire a lease before sending control commands`
  }
}

export class AgentControlDisabled extends Schema.TaggedError<AgentControlDisabled, { readonly brand: unique symbol }>()(
  "AgentControlDisabled",
  {},
) {
  override get message() {
    return "agent control of the debugger is off; enable it in the TUI before requesting control"
  }
}

export class StaleState extends Schema.TaggedError<StaleState, { readonly brand: unique symbol }>()("StaleState", {
  generation: Schema.Literals(["attachment", "pause"]),
  requested: Schema.Int,
  current: Schema.Int,
}) {
  override get message() {
    return `the request names ${this.generation} generation ${this.requested}, but the current one is ${this.current}; read the current debugger state before sending a new request`
  }
}

export class CommandBusy extends Schema.TaggedError<CommandBusy, { readonly brand: unique symbol }>()(
  "CommandBusy",
  {},
) {
  override get message() {
    return "another debugger command is still running; wait for it to finish before sending a new request"
  }
}

export const DebuggerCommand = Schema.Literals(["pause", "resume", "interrupt", "setPauseOnDefects"])

export type DebuggerCommand = typeof DebuggerCommand.Type

export class OutcomeUnknown extends Schema.TaggedError<OutcomeUnknown, { readonly brand: unique symbol }>()(
  "OutcomeUnknown",
  {
    command: DebuggerCommand,
    timeout: Schema.Duration,
  },
) {
  override get message() {
    return `${this.command} got no answer within ${Duration.format(this.timeout)}, so whether the debuggee acted on it is unknown; inspect the current debugger state before issuing another command`
  }
}
