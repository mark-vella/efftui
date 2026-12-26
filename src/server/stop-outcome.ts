import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Schema from "effect/Schema"

import { stateDirectory } from "@efftui/app/state-directory.ts"
import { Port } from "@efftui/config/Port.ts"

import { InstanceId } from "./Api.ts"
import { Pid } from "./lock.ts"
import type { SessionRecord } from "./record.ts"
import { StateUnavailable } from "./state-error.ts"

export class SessionStopFailed extends Schema.TaggedError<SessionStopFailed, { readonly brand: unique symbol }>()(
  "SessionStopFailed",
  {
    port: Port,
    id: InstanceId,
    pid: Pid,
    kind: Schema.Literals(["NoStateDirectory", "EncodeFailed", "WriteFailed"]),
    reason: Schema.String,
  },
) {
  override get message() {
    return `The session on port ${this.port} could not export its spans on stop: ${this.reason}. Check existing files in $XDG_STATE_HOME/efftui/exports (or ~/.local/state/efftui/exports when XDG_STATE_HOME is unset) before relying on an export`
  }
}

export class SessionStopUnconfirmed extends Schema.TaggedError<
  SessionStopUnconfirmed,
  { readonly brand: unique symbol }
>()("SessionStopUnconfirmed", {
  port: Port,
  id: InstanceId,
  pid: Pid,
}) {
  override get message() {
    return `The session on port ${this.port} exited without a clean-stop outcome; its export is unconfirmed. Check existing files in $XDG_STATE_HOME/efftui/exports (or ~/.local/state/efftui/exports when XDG_STATE_HOME is unset) before relying on an export`
  }
}

const sessionIdentity = { port: Port, id: InstanceId, pid: Pid }

type SessionIdentity = Pick<SessionRecord, "port" | "id" | "pid">

export const StopOutcome = Schema.TaggedUnion({
  Completed: sessionIdentity,
  Failed: { ...sessionIdentity, failure: SessionStopFailed },
})

const OutcomeJson = Schema.fromJsonString(StopOutcome)

const outcomeFile = Effect.fnUntraced(function* (session: { readonly port: number; readonly id: InstanceId }) {
  const path = yield* Path.Path

  return yield* stateDirectory(path, "sessions").pipe(
    Config.map((directory) => path.join(directory, `${session.port}.${encodeURIComponent(session.id)}.stop.json`)),
  )
})

export const writeStopOutcome = Effect.fn("Session.writeStopOutcome")(function* (
  session: { readonly port: number; readonly id: InstanceId },
  outcome: typeof StopOutcome.Type,
) {
  const fs = yield* FileSystem.FileSystem
  const file = yield* outcomeFile(session)
  const temporary = `${file}.tmp`
  const encoded = yield* Function.pipe(outcome, Schema.encodeEffect(OutcomeJson))

  yield* fs.writeFileString(temporary, encoded, { mode: 0o600 }).pipe(
    Effect.andThen(fs.chmod(temporary, 0o600)),
    Effect.andThen(fs.rename(temporary, file)),
    Effect.onError(() => fs.remove(temporary, { force: true }).pipe(Effect.ignore)),
  )
})

export const takeStopOutcome = Effect.fn("Session.takeStopOutcome")(function* (session: SessionIdentity) {
  const fs = yield* FileSystem.FileSystem
  const file = yield* outcomeFile(session)

  const maybeEncoded = yield* fs.readFileString(file).pipe(
    Effect.asSome,
    Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
  )

  if (Option.isNone(maybeEncoded)) {
    return Option.none<typeof StopOutcome.Type>()
  }

  const outcome = yield* Function.pipe(
    maybeEncoded.value,
    Schema.decodeEffect(OutcomeJson),
    Effect.mapError((cause) => StateUnavailable.make({ port: session.port, detail: cause.message, cause })),
  )

  const matches = (identity: SessionIdentity) =>
    identity.port === session.port && identity.id === session.id && identity.pid === session.pid

  const namesCapturedSession = StopOutcome.match(outcome, {
    Completed: matches,
    Failed: (failed) => matches(failed) && matches(failed.failure),
  })

  if (!namesCapturedSession) {
    return yield* StateUnavailable.make({ port: session.port, detail: `Stop outcome ${file} names another session` })
  }

  yield* fs.remove(file).pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.void))

  return Option.some(outcome)
})
