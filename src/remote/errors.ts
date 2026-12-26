import * as Duration from "effect/Duration"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as SocketServer from "effect/socket/SocketServer"

import {
  CurrentFiberHookTaken,
  DebuggerAlreadyAttached,
  FiberNotFound,
  ForeignInstrumentation,
  InstrumentationConflict,
  InstrumentationFailed,
} from "@efftui/debugger/EffectDebugger.ts"
import {
  InspectorCommandFailed,
  InspectorConnectFailed,
  InspectorDisconnected,
  InspectorError,
  InspectorResponseInvalid,
  InspectorTimedOut,
  InspectorUnresponsive,
} from "@efftui/debugger/InspectorClient.ts"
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

export const inspectorError = ({ reason }: DebuggerApi.InspectorError) =>
  InspectorError.make({
    reason: Match.valueTags(reason, {
      InspectorConnectFailed: ({ url }) => InspectorConnectFailed.make({ url, cause: reportedBySession }),
      InspectorDisconnected: ({ method }) => InspectorDisconnected.make({ method, cause: Option.none() }),
      InspectorCommandFailed: ({ method, code, detail }) => InspectorCommandFailed.make({ method, code, detail }),
      InspectorTimedOut: ({ method, timeout }) => InspectorTimedOut.make({ method, timeout }),
      InspectorUnresponsive: ({ url, timeout }) => InspectorUnresponsive.make({ url, timeout }),
      InspectorResponseInvalid: ({ method }) => InspectorResponseInvalid.make({ method, cause: reportedBySession }),
    }),
  })

export const instrumentationFailed = ({ operation, detail }: DebuggerApi.InstrumentationFailed) =>
  InstrumentationFailed.make({ operation, detail })

export const instrumentationConflict = ({ reason }: DebuggerApi.InstrumentationConflict) =>
  InstrumentationConflict.make({
    reason: Match.valueTags(reason, {
      ForeignInstrumentation: ({ owner, version }) => ForeignInstrumentation.make({ owner, version }),
      CurrentFiberHookTaken: () => CurrentFiberHookTaken.make({}),
    }),
  })

export const debuggerAlreadyAttached = () => DebuggerAlreadyAttached.make({})

export const fiberNotFound = ({ fiberId }: DebuggerApi.FiberNotFound) => FiberNotFound.make({ fiberId })

export const clientNotConnected = ({ clientId }: Api.ClientNotConnected) => ClientNotConnected.make({ clientId })

export const invalidPollInterval = ({ intervalMillis }: Api.InvalidPollInterval) =>
  InvalidPollInterval.make({ interval: Duration.millis(intervalMillis) })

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

export const serverStartFailed = ({ port, reason }: Api.IngestUnavailable) =>
  ServerStartFailed.make({ port, cause: socketServerError(reason) })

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
