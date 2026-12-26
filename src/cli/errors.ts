import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { Port } from "@efftui/config/Port.ts"
import * as DebuggerDomain from "@efftui/debugger/domain.ts"
import { OriginForbidden, UnauthorizedError } from "@efftui/server/Api.ts"
import { SessionRequestFailed } from "@efftui/session/error.ts"

/** `Missing`: no readable record on the port. `Stale`: a record whose session does not answer as itself. */
export class NoSession extends Schema.TaggedError<NoSession, { readonly brand: unique symbol }>()("NoSession", {
  port: Port,
  record: Schema.Literals(["Missing", "Stale"]),
}) {
  override get message() {
    return this.record === "Missing"
      ? `No efftui session is registered on port ${this.port}. Run efftui session --port ${this.port} to find or start a session`
      : `The efftui session registered on port ${this.port} no longer answers. Run efftui session --port ${this.port} to find or start a session`
  }
}

export { SessionNotAdopted } from "@efftui/session/error.ts"

export class SessionUnreachable extends Schema.TaggedError<SessionUnreachable, { readonly brand: unique symbol }>()(
  "SessionUnreachable",
  {
    port: Port,
    apiUrl: Schema.String,
  },
) {
  override get message() {
    return `The session on port ${this.port} does not answer at ${this.apiUrl}`
  }
}

/** Whether the session acted on a request that timed out is unknown. */
export class RequestTimedOut extends Schema.TaggedError<RequestTimedOut, { readonly brand: unique symbol }>()(
  "RequestTimedOut",
  {
    port: Port,
    timeout: Schema.Duration,
  },
) {
  override get message() {
    return `The session on port ${this.port} did not answer within ${Duration.format(this.timeout)}, so whether it acted is unknown. Check the current session state before retrying a change`
  }
}

/** A response the contract does not describe, as from a session started by another efftui version. */
export class UnexpectedResponse extends Schema.TaggedError<UnexpectedResponse, { readonly brand: unique symbol }>()(
  "UnexpectedResponse",
  {
    port: Port,
    status: Schema.Int.pipe(Schema.OptionFromNullOr),
  },
) {
  override get message() {
    return `The session on port ${this.port} answered with a response this efftui cannot read${Option.match(
      this.status,
      {
        onNone: () => "",
        onSome: (status) => ` (status ${status})`,
      },
    )}`
  }
}

export class WriteOutcomeUnknown extends Schema.TaggedError<WriteOutcomeUnknown, { readonly brand: unique symbol }>()(
  "Cli.WriteOutcomeUnknown",
  {
    port: Port,
    apiUrl: Schema.String,
  },
) {
  override get message() {
    return `The session on port ${this.port} at ${this.apiUrl} answered with a response this efftui cannot read; the write may have been applied. Read the session before retrying; efftui session restart replaces an incompatible session`
  }
}

export class ConflictingFlags extends Schema.TaggedError<ConflictingFlags, { readonly brand: unique symbol }>()(
  "ConflictingFlags",
  {
    flags: Schema.Array(Schema.String),
  },
) {
  override get message() {
    return `${Array.join(this.flags, " and ")} cannot be used together`
  }
}

const leaseFileOperations = { read: "read", write: "written", remove: "removed", sweep: "cleaned up" } as const

/** A lease file under `$XDG_STATE_HOME/efftui/leases` could not be read, written or removed. */
export class LeaseFileFailed extends Schema.TaggedError<LeaseFileFailed, { readonly brand: unique symbol }>()(
  "LeaseFileFailed",
  {
    operation: Schema.Literals(["read", "write", "remove", "sweep"]),
  },
) {
  override get message() {
    return `The debugger lease files could not be ${leaseFileOperations[this.operation]}. Check access to efftui's leases directory under XDG_STATE_HOME (or ~/.local/state when unset)`
  }
}

export class InvalidEventTopics extends Schema.TaggedError<InvalidEventTopics, { readonly brand: unique symbol }>()(
  "InvalidEventTopics",
  {
    topics: Schema.String,
  },
) {
  override get message() {
    return "Event topics must be a nonempty comma-separated list of clients, metrics, polling, debugger, spans or ingest"
  }
}

export const LeaseReleaseOutcome = Schema.TaggedUnion({
  Retained: {},
  Released: {},
  Failed: {
    failure: Schema.Union([
      SessionUnreachable,
      RequestTimedOut,
      UnexpectedResponse,
      WriteOutcomeUnknown,
      UnauthorizedError,
      OriginForbidden,
      DebuggerDomain.LeaseHeld,
      DebuggerDomain.LeaseNotHeld,
      DebuggerDomain.CommandBusy,
      SessionRequestFailed,
      LeaseFileFailed,
    ]),
  },
})

export class LeasePersistenceFailed extends Schema.TaggedError<
  LeasePersistenceFailed,
  { readonly brand: unique symbol }
>()("LeasePersistenceFailed", {
  save: LeaseFileFailed,
  release: LeaseReleaseOutcome,
}) {
  override get message() {
    return LeaseReleaseOutcome.match(this.release, {
      Retained: () =>
        "The debugger lease token could not be saved; the previously kept lease was retained. Check access to efftui's state directory before attaching again",
      Released: () =>
        "The debugger lease token could not be saved; the fresh lease was released. Check access to efftui's state directory before attaching again",
      Failed: () =>
        "The debugger lease token could not be saved; cleanup of the fresh lease could not be confirmed. Check access to efftui's state directory, then run efftui debugger state for the same session and agent to check who holds control before attaching again",
    })
  }
}
