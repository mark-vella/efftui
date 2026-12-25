import * as Duration from "effect/Duration"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as SocketServer from "effect/socket/SocketServer"

import * as EffectDebugger from "@efftui/debugger/EffectDebugger.ts"
import * as InspectorClient from "@efftui/debugger/InspectorClient.ts"
import { ClientNotConnected, ServerStartFailed } from "@efftui/devtools/error.ts"
import { InvalidPollInterval } from "@efftui/metrics/error.ts"
import type * as Api from "@efftui/server/Api.ts"
import type * as DebuggerApi from "@efftui/server/DebuggerApi.ts"
import { SessionExportFailed } from "@efftui/session/error.ts"

/** A capability that stays inside the session process: its raw DevTools telemetry and metrics snapshots. */
export class RemoteUnsupported extends Schema.TaggedError<RemoteUnsupported, { readonly brand: unique symbol }>()(
  "Remote.Unsupported",
  {
    operation: Schema.String,
  },
) {
  override get message() {
    return `Cannot run ${this.operation} from a remote client; it is available only inside the session process`
  }
}

const reportedBySession = "reported by the session"

export const inspectorError = (failure: DebuggerApi.InspectorError) =>
  InspectorClient.InspectorError.make({
    reason: Match.valueTags(failure.reason, {
      InspectorConnectFailed: (connectFailed) =>
        InspectorClient.InspectorConnectFailed.make({ url: connectFailed.url, cause: reportedBySession }),
      InspectorDisconnected: (disconnected) =>
        InspectorClient.InspectorDisconnected.make({ method: disconnected.method, cause: Option.none() }),
      InspectorCommandFailed: (commandFailed) =>
        InspectorClient.InspectorCommandFailed.make({
          method: commandFailed.method,
          code: commandFailed.code,
          detail: commandFailed.detail,
        }),
      InspectorTimedOut: (timedOut) =>
        InspectorClient.InspectorTimedOut.make({ method: timedOut.method, timeout: timedOut.timeout }),
      InspectorUnresponsive: (unresponsive) =>
        InspectorClient.InspectorUnresponsive.make({ url: unresponsive.url, timeout: unresponsive.timeout }),
      InspectorResponseInvalid: (responseInvalid) =>
        InspectorClient.InspectorResponseInvalid.make({ method: responseInvalid.method, cause: reportedBySession }),
    }),
  })

export const instrumentationFailed = (failure: DebuggerApi.InstrumentationFailed) =>
  EffectDebugger.InstrumentationFailed.make({ operation: failure.operation, detail: failure.detail })

export const instrumentationConflict = (conflict: DebuggerApi.InstrumentationConflict) =>
  EffectDebugger.InstrumentationConflict.make({
    reason: Match.valueTags(conflict.reason, {
      ForeignInstrumentation: (foreign) =>
        EffectDebugger.ForeignInstrumentation.make({ owner: foreign.owner, version: foreign.version }),
      CurrentFiberHookTaken: () => EffectDebugger.CurrentFiberHookTaken.make({}),
    }),
  })

export const debuggerAlreadyAttached = () => EffectDebugger.DebuggerAlreadyAttached.make({})

export const fiberNotFound = (notFound: DebuggerApi.FiberNotFound) =>
  EffectDebugger.FiberNotFound.make({ fiberId: notFound.fiberId })

export const clientNotConnected = (notConnected: Api.ClientNotConnected) =>
  ClientNotConnected.make({ clientId: notConnected.clientId })

export const invalidPollInterval = (invalid: Api.InvalidPollInterval) =>
  InvalidPollInterval.make({ interval: Duration.millis(invalid.intervalMillis) })

type IngestFailure = typeof Api.IngestFailure.Type

const systemCode = {
  AddressInUse: "EADDRINUSE",
  PermissionDenied: "EACCES",
  OpenFailed: "EIO",
} as const satisfies { readonly [Reason in IngestFailure]: string }

const describedFailure = {
  AddressInUse: "another process is listening on the port",
  PermissionDenied: "permission to listen on the port was denied",
  OpenFailed: "the DevTools listener could not start",
} as const satisfies { readonly [Reason in IngestFailure]: string }

/** The listener failure the session reported, as a socket error whose cause carries the matching system code. */
export const socketServerError = (reason: IngestFailure) =>
  new SocketServer.SocketServerError({
    reason: new SocketServer.SocketServerOpenError({
      cause: Object.assign(new Error(describedFailure[reason]), { code: systemCode[reason] }),
    }),
  })

export const serverStartFailed = (unavailable: Api.IngestUnavailable) =>
  ServerStartFailed.make({ port: unavailable.port, cause: socketServerError(unavailable.reason) })

export const sessionExportFailed = (error: Api.SessionExportFailed) =>
  SessionExportFailed.make({ kind: error.kind, reason: error.message, cause: reportedBySession })

export class RemoteSessionIncompatible extends Schema.TaggedError<
  RemoteSessionIncompatible,
  { readonly brand: unique symbol }
>()("Remote.SessionIncompatible", {
  apiUrl: Schema.String,
  sessionVersion: Schema.String,
  clientVersion: Schema.String,
}) {
  override get message() {
    return `The session at ${this.apiUrl} runs efftui ${this.sessionVersion}; this efftui ${this.clientVersion} cannot read its protocol. Run efftui session restart to replace it`
  }
}
