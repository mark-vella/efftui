import * as Match from "effect/Match"

import type * as EffectDebugger from "@efftui/debugger/EffectDebugger.ts"
import type * as InspectorClient from "@efftui/debugger/InspectorClient.ts"
import * as DebuggerApi from "@efftui/server/DebuggerApi.ts"

const inspectorFailure = DebuggerApi.InspectorError.fields.reason.cases

const instrumentationOwner = DebuggerApi.InstrumentationConflict.fields.reason.cases

const inspectorError = (error: InspectorClient.InspectorError) =>
  DebuggerApi.InspectorError.make({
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
  DebuggerApi.InstrumentationFailed.make({ operation: error.operation, detail: error.detail })

const instrumentationConflict = (error: EffectDebugger.InstrumentationConflict) =>
  DebuggerApi.InstrumentationConflict.make({
    reason: Match.valueTags(error.reason, {
      ForeignInstrumentation: (reason) =>
        instrumentationOwner.ForeignInstrumentation.make({ owner: reason.owner, version: reason.version }),
      CurrentFiberHookTaken: () => instrumentationOwner.CurrentFiberHookTaken.make({}),
    }),
  })

const fiberNotFound = (error: EffectDebugger.FiberNotFound) =>
  DebuggerApi.FiberNotFound.make({ fiberId: error.fiberId })

export const inspectorFailures = { InspectorError: inspectorError }

export const debuggerFailures = { ...inspectorFailures, InstrumentationFailed: instrumentationFailed }

export const interruptFailures = { ...debuggerFailures, FiberNotFound: fiberNotFound }

export const attachFailures = {
  ...debuggerFailures,
  InstrumentationConflict: instrumentationConflict,
  DebuggerAlreadyAttached: () => DebuggerApi.DebuggerAlreadyAttached.make({}),
}
