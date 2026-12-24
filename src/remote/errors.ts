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
  new InspectorError({
    reason: Match.valueTags(reason, {
      InspectorConnectFailed: ({ url }) => new InspectorConnectFailed({ url, cause: reportedBySession }),
      InspectorDisconnected: ({ method }) => new InspectorDisconnected({ method, cause: Option.none() }),
      InspectorCommandFailed: ({ method, code, detail }) => new InspectorCommandFailed({ method, code, detail }),
      InspectorTimedOut: ({ method, timeout }) => new InspectorTimedOut({ method, timeout }),
      InspectorUnresponsive: ({ url, timeout }) => new InspectorUnresponsive({ url, timeout }),
      InspectorResponseInvalid: ({ method }) => new InspectorResponseInvalid({ method, cause: reportedBySession }),
    }),
  })

export const instrumentationFailed = ({ operation, detail }: DebuggerApi.InstrumentationFailed) =>
  new InstrumentationFailed({ operation, detail })

export const instrumentationConflict = ({ reason }: DebuggerApi.InstrumentationConflict) =>
  new InstrumentationConflict({
    reason: Match.valueTags(reason, {
      ForeignInstrumentation: ({ owner, version }) => new ForeignInstrumentation({ owner, version }),
      CurrentFiberHookTaken: () => new CurrentFiberHookTaken(),
    }),
  })

export const debuggerAlreadyAttached = () => new DebuggerAlreadyAttached()

export const fiberNotFound = ({ fiberId }: DebuggerApi.FiberNotFound) => new FiberNotFound({ fiberId })

export const clientNotConnected = ({ clientId }: Api.ClientNotConnected) => new ClientNotConnected({ clientId })

export const invalidPollInterval = ({ intervalMillis }: Api.InvalidPollInterval) =>
  new InvalidPollInterval({ interval: Duration.millis(intervalMillis) })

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
  new ServerStartFailed({ port, cause: socketServerError(reason) })

export const sessionExportFailed = (error: Api.SessionExportFailed) =>
  new SessionExportFailed({ kind: error.kind, reason: error.message, cause: reportedBySession })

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
