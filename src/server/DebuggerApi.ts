import * as Duration from "effect/Duration"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint"
import * as HttpApiGroup from "effect/http-api/HttpApiGroup"
import * as HttpApiSchema from "effect/http-api/HttpApiSchema"
import * as OpenApi from "effect/http-api/OpenApi"

import * as DebuggerDomain from "@efftui/debugger/domain.ts"
import { SourceLocation } from "@efftui/editor/SourceLocation.ts"
import { ConsumerFromLabel } from "@efftui/session/consumer.ts"
import { SessionRequestFailed } from "@efftui/session/error.ts"

import { ListMeta } from "./ListMeta.ts"

/** The request header that carries a debugger lease token. A request carrying the holder's token renews the lease. */
export const LeaseHeader = "x-efftui-lease"

/**
 * The consumer a write is attributed to, as `<kind>:<name>` with kind `tui` or `agent`, for example `agent:claude`. A
 * write without it is attributed to `agent:unnamed`. On `GET /api/events` it names the consumer the stream is open for.
 */
export const ConsumerHeader = "x-efftui-consumer"

export const FiberId = Schema.Int.pipe(Schema.brand("FiberId"))

export const RemoteObjectId = Schema.String.pipe(Schema.brand("RemoteObjectId"))

/** A `Reference` can be expanded with `GET /api/debugger/objects/{objectId}` while its pause lasts. */
export const RemoteValueView = Schema.TaggedUnion({
  Primitive: { display: Schema.String },
  Reference: { display: Schema.String, objectId: RemoteObjectId },
})

export type VariableView = typeof VariableView.Type

export const VariableView = Schema.Struct({ name: Schema.String, value: RemoteValueView })

export type SpanFrameView = typeof SpanFrameView.Type

export const SpanFrameView = Schema.TaggedUnion({
  Span: {
    spanId: Schema.String,
    traceId: Schema.String,
    name: Schema.String,
    location: SourceLocation.pipe(Schema.OptionFromNullOr),
    attributes: Schema.Array(VariableView),
  },
  ExternalSpan: { spanId: Schema.String, traceId: Schema.String },
})

export type FiberView = typeof FiberView.Type

/**
 * `firstSeenAt` is when the debugger first saw the fiber run; `span`, `location` and `attributes` are those of its
 * innermost span.
 */
export const FiberView = Schema.Struct({
  id: FiberId,
  current: Schema.Boolean,
  interruptible: Schema.Boolean,
  interrupted: Schema.Boolean,
  children: Schema.Array(FiberId),
  firstSeenAt: Schema.DateTimeUtc,
  seenFor: Schema.Duration,
  span: Schema.String.pipe(Schema.OptionFromNullOr),
  location: SourceLocation.pipe(Schema.OptionFromNullOr),
  attributes: Schema.Array(VariableView),
})

const captured = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct({
    attachmentGeneration: DebuggerDomain.AttachmentGeneration,
    pauseGeneration: DebuggerDomain.PauseGeneration,
    ...fields,
    meta: ListMeta,
  })

/** The services of the fiber running at the pause, or of the dying fiber at a defect pause. */
export const ContextView = captured({ variables: Schema.Array(VariableView) })

/** Innermost span first. */
export const SpanStackView = captured({ frames: Schema.Array(SpanFrameView) })

export const FibersView = captured({ fibers: Schema.Array(FiberView) })

/** What a defect pause revealed: where the defect was raised and its values. Empty at any other pause. */
export const RevealView = captured({
  location: SourceLocation.pipe(Schema.OptionFromNullOr),
  values: Schema.Array(VariableView),
})

export const ObjectView = Schema.Struct({
  pauseGeneration: DebuggerDomain.PauseGeneration,
  variables: Schema.Array(VariableView),
  meta: ListMeta,
})

/**
 * `leaseGeneration` and `authorityId` number the lease like `DebuggerStatus`; a session that predates them omits them.
 */
export const LeaseView = Schema.Struct({
  leaseToken: DebuggerDomain.LeaseToken,
  leaseGeneration: DebuggerDomain.LeaseGeneration.pipe(Schema.OptionFromOptionalKey),
  authorityId: DebuggerDomain.AuthorityId.pipe(Schema.OptionFromOptionalKey),
})

export type AttachView = typeof AttachView.Type

/**
 * `leaseToken`, `leaseGeneration` and `authorityId` are those of the lease the attachment is held under, acquired by
 * the attach when the request carried none. A session that predates `leaseGeneration` and `authorityId` omits them.
 */
export const AttachView = Schema.Struct({
  leaseToken: DebuggerDomain.LeaseToken,
  leaseGeneration: DebuggerDomain.LeaseGeneration.pipe(Schema.OptionFromOptionalKey),
  authorityId: DebuggerDomain.AuthorityId.pipe(Schema.OptionFromOptionalKey),
  attachmentGeneration: DebuggerDomain.AttachmentGeneration,
  dialect: DebuggerDomain.Dialect,
  foundPauseOnDefects: Schema.Boolean,
})

export class ConsumerRequired extends Schema.TaggedError<ConsumerRequired, { readonly brand: unique symbol }>()(
  "ConsumerRequired",
  {},
  { httpApiStatus: 400 },
) {
  override get message() {
    return "Debugger attach requires a consumer when no lease is supplied. Include consumer in the request body with kind (tui or agent) and a non-empty name"
  }
}

export class AgentControlReserved extends Schema.TaggedError<AgentControlReserved, { readonly brand: unique symbol }>()(
  "AgentControlReserved",
  { consumer: DebuggerDomain.Consumer },
  { httpApiStatus: 403 },
) {
  override get message() {
    return "Agent debugger control can only be changed by the TUI. Turn agent control on or off in the TUI debugger controls"
  }
}

export class InvalidInspectorUrl extends Schema.TaggedError<InvalidInspectorUrl, { readonly brand: unique symbol }>()(
  "InvalidInspectorUrl",
  { url: Schema.String },
  { httpApiStatus: 400 },
) {
  override get message() {
    return `Debugger attach requires a valid ws:// or wss:// inspector URL. Use the WebSocket URL reported by the debuggee`
  }
}

export class FiberNotFound extends Schema.TaggedError<FiberNotFound, { readonly brand: unique symbol }>()(
  "FiberNotFound",
  { fiberId: FiberId },
  { httpApiStatus: 404 },
) {
  override get message() {
    return `Fiber #${this.fiberId} is no longer available. Refresh the fiber list before choosing a fiber to interrupt`
  }
}

export class DebuggerAlreadyAttached extends Schema.TaggedError<
  DebuggerAlreadyAttached,
  { readonly brand: unique symbol }
>()("DebuggerAlreadyAttached", {}, { httpApiStatus: 409 }) {
  override get message() {
    return "Another debugger is attached to the debuggee. Disconnect it before attaching efftui"
  }
}

const InstrumentationOwner = Schema.TaggedUnion({
  ForeignInstrumentation: {
    owner: Schema.String.pipe(Schema.OptionFromNullOr),
    version: Schema.Finite.pipe(Schema.OptionFromNullOr),
  },
  CurrentFiberHookTaken: {},
})

export class InstrumentationConflict extends Schema.TaggedError<
  InstrumentationConflict,
  { readonly brand: unique symbol }
>()("InstrumentationConflict", { reason: InstrumentationOwner }, { httpApiStatus: 409 }) {
  override get message() {
    return InstrumentationOwner.match(this.reason, {
      ForeignInstrumentation: (foreign) =>
        `another Effect instrumentation is installed in the debuggee (owner ${Option.getOrElse(foreign.owner, () => "unknown")})`,
      CurrentFiberHookTaken: () => "another tool holds Effect's current-fiber hook",
    })
  }
}

export class InstrumentationFailed extends Schema.TaggedError<
  InstrumentationFailed,
  { readonly brand: unique symbol }
>()("InstrumentationFailed", { operation: Schema.String, detail: Schema.String }, { httpApiStatus: 502 }) {
  override get message() {
    return `the Effect instrumentation failed in ${this.operation}: ${this.detail}`
  }
}

const InspectorFailure = Schema.TaggedUnion({
  InspectorConnectFailed: { url: Schema.String },
  InspectorDisconnected: { method: Schema.String },
  InspectorCommandFailed: {
    method: Schema.String,
    code: Schema.Int.pipe(Schema.OptionFromNullOr),
    detail: Schema.String.pipe(Schema.OptionFromNullOr),
  },
  InspectorTimedOut: { method: Schema.String, timeout: Schema.Duration },
  InspectorUnresponsive: { url: Schema.String, timeout: Schema.Duration },
  InspectorResponseInvalid: { method: Schema.String },
})

export class InspectorError extends Schema.TaggedError<InspectorError, { readonly brand: unique symbol }>()(
  "InspectorError",
  { reason: InspectorFailure },
  { httpApiStatus: 502 },
) {
  override get message() {
    return InspectorFailure.match(this.reason, {
      InspectorConnectFailed: (connectFailed) =>
        `could not connect to the inspector at ${connectFailed.url}; check that the program is running and that this is its current inspector URL`,
      InspectorDisconnected: (disconnected) => `the debuggee disconnected during ${disconnected.method}`,
      InspectorCommandFailed: (commandFailed) => {
        const reportedCode = Option.match(commandFailed.code, {
          onNone: () => "",
          onSome: (value) => ` (code ${value})`,
        })

        return `${commandFailed.method} was refused${reportedCode}: ${Option.getOrElse(commandFailed.detail, () => "no reason given")}`
      },
      InspectorTimedOut: (timedOut) =>
        `${timedOut.method} got no answer within ${Duration.format(timedOut.timeout)}; whether the debuggee acted on the request is unknown`,
      InspectorUnresponsive: (unresponsive) =>
        `the debuggee at ${unresponsive.url} did not answer within ${Duration.format(unresponsive.timeout)} (another debugger may be holding it paused)`,
      InspectorResponseInvalid: (responseInvalid) =>
        `the reply to ${responseInvalid.method} could not be read; whether the debuggee acted on the request is unknown`,
    })
  }
}

const leaseHeaders = { [LeaseHeader]: DebuggerDomain.LeaseToken.pipe(Schema.optionalKey) }

const heldLeaseHeaders = { [LeaseHeader]: DebuggerDomain.LeaseToken }

const conflict = HttpApiSchema.status(409)

const notAttached = DebuggerDomain.NotAttached.pipe(conflict)

const notPaused = DebuggerDomain.NotPaused.pipe(conflict)

const leaseHeld = DebuggerDomain.LeaseHeld.pipe(conflict)

const leaseNotHeld = DebuggerDomain.LeaseNotHeld.pipe(HttpApiSchema.status(410))

const agentControlDisabled = DebuggerDomain.AgentControlDisabled.pipe(HttpApiSchema.status(403))

const staleState = DebuggerDomain.StaleState.pipe(conflict)

const commandBusy = DebuggerDomain.CommandBusy.pipe(conflict)

const outcomeUnknown = DebuggerDomain.OutcomeUnknown.pipe(HttpApiSchema.status(504))

/** Complete reads preserve the authority capture; the default stays within the agent response budget. */
export const CaptureDetail = Schema.Literals(["budgeted", "complete"])

const captureQuery = { detail: CaptureDetail.pipe(Schema.optionalKey) }

const captureErrors = [notAttached, notPaused, InspectorError, InstrumentationFailed]

const commandErrors = [notAttached, leaseHeld, staleState, commandBusy, outcomeUnknown, InspectorError]

/**
 * The debugger, through the authority every consumer shares. Reads need no lease. A request carrying the holder's
 * token renews it. Commands name the attachment generation they were issued against, and a mismatch is `StaleState`.
 * Agents need agent control, which only a `tui` consumer turns on or off.
 */
export class DebuggerGroup extends HttpApiGroup.make("debugger")
  .add(
    HttpApiEndpoint.get("status", "/api/debugger", {
      headers: leaseHeaders,
      success: DebuggerDomain.DebuggerStatus,
      error: SessionRequestFailed,
    }),
    HttpApiEndpoint.get("context", "/api/debugger/context", {
      headers: leaseHeaders,
      query: captureQuery,
      success: ContextView,
      error: [...captureErrors, SessionRequestFailed],
    }),
    HttpApiEndpoint.get("spanStack", "/api/debugger/span-stack", {
      headers: leaseHeaders,
      query: captureQuery,
      success: SpanStackView,
      error: [...captureErrors, SessionRequestFailed],
    }),
    HttpApiEndpoint.get("fibers", "/api/debugger/fibers", {
      headers: leaseHeaders,
      query: captureQuery,
      success: FibersView,
      error: [...captureErrors, SessionRequestFailed],
    }),
    HttpApiEndpoint.get("reveal", "/api/debugger/reveal", {
      headers: leaseHeaders,
      query: captureQuery,
      success: RevealView,
      error: [...captureErrors, SessionRequestFailed],
    }),
    HttpApiEndpoint.get("object", "/api/debugger/objects/:objectId", {
      params: { objectId: RemoteObjectId },
      query: { pauseGeneration: DebuggerDomain.PauseGeneration, ...captureQuery },
      headers: leaseHeaders,
      success: ObjectView,
      error: [notAttached, notPaused, staleState, InspectorError, SessionRequestFailed],
    }),
    HttpApiEndpoint.post("acquire", "/api/debugger/lease", {
      payload: Schema.Struct({ consumer: DebuggerDomain.Consumer }),
      success: LeaseView,
      error: [leaseHeld, agentControlDisabled, commandBusy, SessionRequestFailed],
    }),
    HttpApiEndpoint.put("renew", "/api/debugger/lease", {
      headers: heldLeaseHeaders,
      error: [leaseHeld, leaseNotHeld, SessionRequestFailed],
    }),
    HttpApiEndpoint.delete("release", "/api/debugger/lease", {
      headers: heldLeaseHeaders,
      error: [leaseHeld, leaseNotHeld, commandBusy, SessionRequestFailed],
    }),
    HttpApiEndpoint.post("attach", "/api/debugger/attach", {
      headers: leaseHeaders,
      payload: Schema.Struct({ url: Schema.String, consumer: DebuggerDomain.Consumer.pipe(Schema.optionalKey) }),
      success: AttachView,
      error: [
        ConsumerRequired,
        InvalidInspectorUrl,
        leaseHeld,
        leaseNotHeld,
        agentControlDisabled,
        commandBusy,
        DebuggerAlreadyAttached,
        InstrumentationConflict,
        InspectorError,
        InstrumentationFailed,
        SessionRequestFailed,
      ],
    }),
    HttpApiEndpoint.post("detach", "/api/debugger/detach", {
      headers: leaseHeaders,
      error: [notAttached, leaseHeld, commandBusy, SessionRequestFailed],
    }),
    HttpApiEndpoint.post("pause", "/api/debugger/pause", {
      headers: leaseHeaders,
      payload: Schema.Struct({ attachmentGeneration: DebuggerDomain.AttachmentGeneration }),
      error: [...commandErrors, SessionRequestFailed],
    }),
    HttpApiEndpoint.post("resume", "/api/debugger/resume", {
      headers: leaseHeaders,
      payload: Schema.Struct({ attachmentGeneration: DebuggerDomain.AttachmentGeneration }),
      error: [...commandErrors, SessionRequestFailed],
    }),
    HttpApiEndpoint.post("interrupt", "/api/debugger/fibers/:fiberId/interrupt", {
      params: { fiberId: FiberId },
      headers: leaseHeaders,
      payload: Schema.Struct({
        attachmentGeneration: DebuggerDomain.AttachmentGeneration,
        pauseGeneration: DebuggerDomain.PauseGeneration,
      }),
      error: [...commandErrors, notPaused, FiberNotFound, InstrumentationFailed, SessionRequestFailed],
    }),
    HttpApiEndpoint.put("pauseOnDefects", "/api/debugger/pause-on-defects", {
      headers: leaseHeaders,
      payload: Schema.Struct({ enabled: Schema.Boolean, attachmentGeneration: DebuggerDomain.AttachmentGeneration }),
      error: [...commandErrors, InstrumentationFailed, SessionRequestFailed],
    }),
    HttpApiEndpoint.put("agentControl", "/api/debugger/agent-control", {
      headers: { [ConsumerHeader]: ConsumerFromLabel.pipe(Schema.optionalKey) },
      payload: Schema.Struct({ enabled: Schema.Boolean }),
      error: [AgentControlReserved, SessionRequestFailed],
    }),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "Debugger",
      description: "The debugger attachment, its controller lease and the cached pause capture",
    }),
  ) {}
