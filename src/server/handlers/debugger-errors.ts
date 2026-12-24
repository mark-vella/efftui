import * as Match from "effect/Match"

import type * as EffectDebugger from "@efftui/debugger/EffectDebugger.ts"
import type * as InspectorClient from "@efftui/debugger/InspectorClient.ts"
import * as DebuggerApi from "@efftui/server/DebuggerApi.ts"

const inspectorFailure = DebuggerApi.InspectorError.fields.reason.cases

const instrumentationOwner = DebuggerApi.InstrumentationConflict.fields.reason.cases

const inspectorError = (error: InspectorClient.InspectorError) =>
  new DebuggerApi.InspectorError({
    reason: Match.valueTags(error.reason, {
      InspectorConnectFailed: (reason) => inspectorFailure.InspectorConnectFailed.make({ url: reason.url }),
      InspectorDisconnected: (reason) => inspectorFailure.InspectorDisconnected.make({ method: reason.method }),
      InspectorCommandFailed: (reason) =>
        inspectorFailure.InspectorCommandFailed.make({
          method: reason.method,
          code: reason.code,
          detail: reason.detail,
        }),
      InspectorTimedOut: (reason) =>
        inspectorFailure.InspectorTimedOut.make({ method: reason.method, timeout: reason.timeout }),
      InspectorUnresponsive: (reason) =>
        inspectorFailure.InspectorUnresponsive.make({ url: reason.url, timeout: reason.timeout }),
      InspectorResponseInvalid: (reason) => inspectorFailure.InspectorResponseInvalid.make({ method: reason.method }),
    }),
  })

const instrumentationFailed = (error: EffectDebugger.InstrumentationFailed) =>
  new DebuggerApi.InstrumentationFailed({ operation: error.operation, detail: error.detail })

const instrumentationConflict = (error: EffectDebugger.InstrumentationConflict) =>
  new DebuggerApi.InstrumentationConflict({
    reason: Match.valueTags(error.reason, {
      ForeignInstrumentation: (reason) =>
        instrumentationOwner.ForeignInstrumentation.make({ owner: reason.owner, version: reason.version }),
      CurrentFiberHookTaken: () => instrumentationOwner.CurrentFiberHookTaken.make({}),
    }),
  })

const fiberNotFound = (error: EffectDebugger.FiberNotFound) => new DebuggerApi.FiberNotFound({ fiberId: error.fiberId })

export const inspectorFailures = { InspectorError: inspectorError }

export const debuggerFailures = { ...inspectorFailures, InstrumentationFailed: instrumentationFailed }

export const interruptFailures = { ...debuggerFailures, FiberNotFound: fiberNotFound }

export const attachFailures = {
  ...debuggerFailures,
  InstrumentationConflict: instrumentationConflict,
  DebuggerAlreadyAttached: () => new DebuggerApi.DebuggerAlreadyAttached(),
}
