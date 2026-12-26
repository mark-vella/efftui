import * as Match from "effect/Match"
import * as Schema from "effect/Schema"

import { Port } from "@efftui/config/Port.ts"

export class SessionNotAdopted extends Schema.TaggedError<SessionNotAdopted, { readonly brand: unique symbol }>()(
  "SessionNotAdopted",
  {
    port: Port,
    cwd: Schema.String,
    sessionCwd: Schema.String,
  },
) {
  override get message() {
    return `The session on port ${this.port} was started in ${this.sessionCwd}; pass --adopt or --session ${this.port} to change it from ${this.cwd}`
  }
}

export const isSessionNotAdopted = Schema.is(SessionNotAdopted)

/**
 * `kind` says which step failed: resolving the state directory, encoding the session, or writing the file. `reason`
 * describes the failure for a person.
 */
export class SessionExportFailed extends Schema.TaggedError<SessionExportFailed, { readonly brand: unique symbol }>()(
  "SessionExport.ExportFailed",
  {
    kind: Schema.Literals(["NoStateDirectory", "EncodeFailed", "WriteFailed"]),
    reason: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message() {
    return `Could not export the session: ${this.reason}`
  }
}

/** An operation could not obtain an acknowledged result from the session. Writes are never retried automatically. */
export class SessionRequestFailed extends Schema.TaggedError<SessionRequestFailed, { readonly brand: unique symbol }>()(
  "Session.RequestFailed",
  {
    operation: Schema.String,
    reason: Schema.Union([
      Schema.Literals(["Unavailable", "Refused", "TimedOut", "InvalidResponse"]),
      SessionNotAdopted,
    ]),
  },
  { httpApiStatus: 503 },
) {
  override get message() {
    if (isSessionNotAdopted(this.reason)) {
      return this.reason.message
    }

    return Match.value(this.reason).pipe(
      Match.when(
        "Unavailable",
        () =>
          `Could not confirm ${this.operation}: the session is unavailable. Check session state before retrying a change; it may already have been applied`,
      ),
      Match.when(
        "TimedOut",
        () =>
          `Could not confirm ${this.operation}: the session did not answer in time. Check session state before retrying a change; it may already have been applied`,
      ),
      Match.when(
        "InvalidResponse",
        () =>
          `Could not confirm ${this.operation}: the session response could not be read. Check session state before retrying a change; it may already have been applied`,
      ),
      Match.when(
        "Refused",
        () => `The session refused ${this.operation}: its password or request origin was not accepted`,
      ),
      Match.exhaustive,
    )
  }
}

export const isSessionRequestFailed = Schema.is(SessionRequestFailed)
