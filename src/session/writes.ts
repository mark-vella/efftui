import * as Schema from "effect/Schema"

import { Consumer } from "./consumer.ts"

export type SessionRevision = typeof SessionRevision.Type

/** Counts the shared writes the session has applied, from 0 before the first. */
export const SessionRevision = Schema.Int.pipe(Schema.brand("SessionRevision"))

export type SharedWrite = typeof SharedWrite.Type

export const SharedWrite = Schema.Literals([
  "SelectClient",
  "SetPolling",
  "ResetMetrics",
  "StartServer",
  "StopServer",
  "ExportSession",
])

export type LastWrite = typeof LastWrite.Type

export const LastWrite = Schema.Struct({
  revision: SessionRevision,
  consumer: Consumer,
  write: SharedWrite,
  at: Schema.DateTimeUtc,
})

export type WritesState = typeof WritesState.Type

/** The session's revision and the write that set it; `last` is absent before the first write. */
export const WritesState = Schema.Struct({ revision: SessionRevision, last: LastWrite.pipe(Schema.OptionFromNullOr) })
