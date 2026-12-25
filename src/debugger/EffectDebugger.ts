import * as Array from "effect/Array"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as HashMap from "effect/HashMap"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"
import { fileURLToPath } from "node:url"

import { SourceLocation } from "@efftui/editor/SourceLocation.ts"

import * as InspectorClient from "./InspectorClient.ts"
import { instrumentationApi, instrumentationSource } from "./instrumentation.ts"
import { jsonLiteral } from "./json-literal.ts"

export class InstrumentationFailed extends Schema.TaggedError<
  InstrumentationFailed,
  { readonly brand: unique symbol }
>()("InstrumentationFailed", {
  operation: Schema.String,
  detail: Schema.String,
}) {
  override get message() {
    return `the Effect instrumentation failed in ${this.operation}: ${this.detail}`
  }
}

export type DebuggerError = InspectorClient.InspectorError | InstrumentationFailed

export class ForeignInstrumentation extends Schema.TaggedError<
  ForeignInstrumentation,
  { readonly brand: unique symbol }
>()("ForeignInstrumentation", {
  owner: Schema.String.pipe(Schema.Option),
  version: Schema.Finite.pipe(Schema.Option),
}) {
  override get message() {
    const owner = Option.getOrElse(this.owner, () => "unknown")
    const version = Option.match(this.version, { onNone: () => "unknown", onSome: (value) => `${value}` })

    return `another Effect instrumentation is installed in the debuggee (owner ${owner}, version ${version})`
  }
}

export class CurrentFiberHookTaken extends Schema.TaggedError<
  CurrentFiberHookTaken,
  { readonly brand: unique symbol }
>()("CurrentFiberHookTaken", {}) {
  override get message() {
    return "another tool holds Effect's current-fiber hook"
  }
}

export class InstrumentationConflict extends Schema.TaggedError<
  InstrumentationConflict,
  { readonly brand: unique symbol }
>()("InstrumentationConflict", {
  reason: Schema.Union([ForeignInstrumentation, CurrentFiberHookTaken]),
}) {
  override get message() {
    return this.reason.message
  }
}

/** Bun's inspector rejects a second debugger while another one is attached to the process. */
export class DebuggerAlreadyAttached extends Schema.TaggedError<
  DebuggerAlreadyAttached,
  { readonly brand: unique symbol }
>()("DebuggerAlreadyAttached", {}) {
  override get message() {
    return "another debugger is attached to the debuggee"
  }
}

export type FiberId = typeof FiberId.Type

export const FiberId = Schema.Int.pipe(Schema.brand("FiberId"))

export class FiberNotFound extends Schema.TaggedError<FiberNotFound, { readonly brand: unique symbol }>()(
  "FiberNotFound",
  { fiberId: FiberId },
) {
  override get message() {
    return `fiber #${this.fiberId} is not in the debugger's tracked fibers; refresh the fiber list before choosing a fiber to interrupt`
  }
}

export type RemoteObjectId = typeof RemoteObjectId.Type

export const RemoteObjectId = Schema.String.pipe(Schema.brand("RemoteObjectId"))

export type FiberRecord = typeof FiberRecord.Type

export const FiberRecord = Schema.Struct({
  id: FiberId,
  current: Schema.Boolean,
  interruptible: Schema.Boolean,
  interrupted: Schema.Boolean,
  children: Schema.Array(FiberId),
  firstSeenAt: Schema.DateTimeUtcFromMillis,
  seenFor: Schema.DurationFromMillis,
  span: Schema.String.pipe(Schema.OptionFromNullOr),
  location: SourceLocation.pipe(Schema.OptionFromNullOr),
})

/**
 * A live fiber. Effect v4 fibers carry no start time, so `firstSeenAt` is when the debugger first saw the fiber run,
 * or when it attached for a fiber that was already running. `span`, `location` and `attributes` are those of the
 * innermost span the fiber is in.
 */
export type FiberInfo = {
  readonly attributes: ReadonlyArray<Variable>
} & FiberRecord

export type RemoteValue = Data.TaggedEnum<{
  Primitive: { readonly display: string }
  Reference: { readonly display: string; readonly objectId: RemoteObjectId }
}>

export const RemoteValue = Data.taggedEnum<RemoteValue>()

export type Variable = {
  readonly name: string
  readonly value: RemoteValue
}

export type SpanFrame = Data.TaggedEnum<{
  Span: {
    readonly spanId: string
    readonly traceId: string
    readonly name: string
    readonly location: Option.Option<SourceLocation>
    readonly attributes: ReadonlyArray<Variable>
  }
  ExternalSpan: { readonly spanId: string; readonly traceId: string }
}>

export const SpanFrame = Data.taggedEnum<SpanFrame>()

export type PauseReveal = {
  readonly location: Option.Option<SourceLocation>
  readonly values: ReadonlyArray<Variable>
}

export type DebuggeeState = Data.TaggedEnum<{
  Running: {}
  /** `location` is the top call frame as the inspector reports it; for TypeScript that Bun transpiled it is a position in the transpiled script. */
  Paused: { readonly reason: string; readonly location: Option.Option<SourceLocation> }
  Detached: {}
}>

export const DebuggeeState = Data.taggedEnum<DebuggeeState>()

export type DebugSession = {
  readonly dialect: InspectorClient.Dialect
  /** Emits the current state on subscription, then every transition. */
  readonly state: Stream.Stream<DebuggeeState>
  readonly pause: Effect.Effect<void, InspectorClient.InspectorError>
  readonly resume: Effect.Effect<void, InspectorClient.InspectorError>
  /** Services of the fiber running at the pause, or of the dying fiber at a defect pause; empty outside any fiber. */
  readonly context: Effect.Effect<ReadonlyArray<Variable>, DebuggerError>
  /** Innermost span first, for the same fiber as `context`; at a defect pause, spans the dying fiber opened have already ended. */
  readonly spanStack: Effect.Effect<ReadonlyArray<SpanFrame>, DebuggerError>
  readonly fibers: Effect.Effect<ReadonlyArray<FiberInfo>, DebuggerError>
  /** Expands a reference captured during the current pause; references are released when the debuggee resumes. */
  readonly children: (
    objectId: RemoteObjectId,
  ) => Effect.Effect<ReadonlyArray<Variable>, InspectorClient.InspectorError>
  readonly interruptFiber: (fiberId: FiberId) => Effect.Effect<void, DebuggerError | FiberNotFound>
  readonly pauseOnDefects: Effect.Effect<boolean, DebuggerError>
  /**
   * The setting belongs to the debuggee, so every attached session shares it and detaching any session turns it off.
   * Each arming pauses at most once per defect value, so a reused defect object pauses again only after re-arming.
   */
  readonly setPauseOnDefects: (enabled: boolean) => Effect.Effect<boolean, DebuggerError>
  readonly takePauseReveal: Effect.Effect<PauseReveal, DebuggerError>
}

type RemoteObject = typeof RemoteObject.Type

const RemoteObject = Schema.Struct({
  type: Schema.String,
  description: Schema.String.pipe(Schema.optionalKey),
  value: Schema.Json.pipe(Schema.optionalKey),
  unserializableValue: Schema.String.pipe(Schema.optionalKey),
  objectId: RemoteObjectId.pipe(Schema.optionalKey),
})

type EvaluateReply = typeof EvaluateReply.Type

const EvaluateReply = Schema.Struct({
  result: RemoteObject,
  wasThrown: Schema.Boolean.pipe(Schema.optionalKey),
  exceptionDetails: Schema.Struct({ text: Schema.String, exception: RemoteObject.pipe(Schema.optionalKey) }).pipe(
    Schema.optionalKey,
  ),
})

type PropertyDescriptor = typeof PropertyDescriptor.Type

const PropertyDescriptor = Schema.Struct({
  name: Schema.String,
  value: RemoteObject.pipe(Schema.optionalKey),
})

const CdpProperties = Schema.Struct({ result: Schema.Array(PropertyDescriptor) })

const WebKitProperties = Schema.Struct({ properties: Schema.Array(PropertyDescriptor) })

const Acknowledged = Schema.Struct({})

const InstallOutcome = Schema.Union([
  Schema.TaggedStruct("Installed", {}),
  Schema.TaggedStruct("AlreadyInstalled", {}),
  Schema.TaggedStruct("Incompatible", {
    owner: Schema.String.pipe(Schema.OptionFromNullOr),
    version: Schema.Finite.pipe(Schema.OptionFromNullOr),
  }),
  Schema.TaggedStruct("FiberHookTaken", {}),
])

const SpanRecord = Schema.Union([
  Schema.TaggedStruct("Span", {
    spanId: Schema.String,
    traceId: Schema.String,
    name: Schema.String,
    location: SourceLocation.pipe(Schema.OptionFromNullOr),
  }),
  Schema.TaggedStruct("ExternalSpan", { spanId: Schema.String, traceId: Schema.String }),
])

const RevealLocation = SourceLocation.pipe(Schema.OptionFromNullOr, Schema.fromJsonString)

const objectGroup = "efftui"

const attributeReads = 32

const webKitDebuggerTaken = "Debugger domain already enabled"

const webKitPrototypeProperty = "__proto__"

const pathOfScriptUrl = (url: string): Option.Option<string> =>
  Match.value(url).pipe(
    Match.when("", () => Option.none<string>()),
    Match.when(
      (candidate) => candidate.startsWith("file://"),
      (fileUrl) => Option.some(fileURLToPath(fileUrl)),
    ),
    Match.orElse((path) => Option.some(path)),
  )

const display = (remote: RemoteObject): string =>
  Match.value(remote.type).pipe(
    Match.when("string", () => jsonLiteral(remote.value ?? "")),
    Match.when("undefined", () => "undefined"),
    Match.orElse(() => remote.description ?? remote.unserializableValue ?? jsonLiteral(remote.value ?? null)),
  )

const toRemoteValue = (remote: RemoteObject): RemoteValue =>
  remote.objectId === undefined
    ? RemoteValue.Primitive({ display: display(remote) })
    : RemoteValue.Reference({ display: display(remote), objectId: remote.objectId })

const toVariables = (descriptors: ReadonlyArray<PropertyDescriptor>): ReadonlyArray<Variable> =>
  Function.pipe(
    descriptors,
    Array.filter((descriptor) => descriptor.name !== webKitPrototypeProperty),
    Array.map((descriptor) =>
      Option.map(Option.fromUndefinedOr(descriptor.value), (value) => ({
        name: descriptor.name,
        value: toRemoteValue(value),
      })),
    ),
    Array.getSomes,
  )

const cdpThrown = (reply: EvaluateReply): Option.Option<string> =>
  Option.map(Option.fromNullishOr(reply.exceptionDetails), (details) => details.exception?.description ?? details.text)

const webKitThrown = (reply: EvaluateReply): Option.Option<string> =>
  reply.wasThrown === true ? Option.some(display(reply.result)) : Option.none()

const thrownMessage = (reply: EvaluateReply): Option.Option<string> =>
  Option.orElse(cdpThrown(reply), () => webKitThrown(reply))

type Evaluation = { readonly operation: string; readonly expression: string }

const makeSession = Effect.fnUntraced(function* (connection: InspectorClient.InspectorConnection) {
  const events = yield* connection.subscribe
  const state = yield* SubscriptionRef.make<DebuggeeState>(DebuggeeState.Running())
  const scriptPaths = yield* Ref.make(HashMap.empty<string, string>())

  const evaluate = Effect.fnUntraced(function* (evaluation: Evaluation & { readonly returnByValue: boolean }) {
    const { operation, expression, returnByValue } = evaluation

    const reply = yield* connection.send(
      "Runtime.evaluate",
      { expression, returnByValue, objectGroup, silent: true },
      EvaluateReply,
    )

    return yield* Option.match(thrownMessage(reply), {
      onNone: () => Effect.succeed(reply.result),
      onSome: (detail) => Effect.fail(InstrumentationFailed.make({ operation, detail })),
    })
  })

  const evaluateValue = <A>(evaluation: Evaluation & { readonly schema: Schema.Decoder<A> }) =>
    evaluate({ operation: evaluation.operation, expression: evaluation.expression, returnByValue: true }).pipe(
      Effect.flatMap((remote) =>
        Function.pipe(
          remote.value,
          Schema.decodeEffect(evaluation.schema),
          Effect.mapError((error) =>
            InstrumentationFailed.make({ operation: evaluation.operation, detail: error.message }),
          ),
        ),
      ),
    )

  const properties = (objectId: RemoteObjectId) => {
    const params = { objectId, ownProperties: true }

    return Match.value(connection.dialect).pipe(
      Match.when("Cdp", () =>
        connection.send("Runtime.getProperties", params, CdpProperties).pipe(Effect.map((reply) => reply.result)),
      ),
      Match.when("WebKit", () =>
        connection
          .send("Runtime.getProperties", params, WebKitProperties)
          .pipe(Effect.map((reply) => reply.properties)),
      ),
      Match.exhaustive,
    )
  }

  const children = (objectId: RemoteObjectId) => properties(objectId).pipe(Effect.map(toVariables))

  const evaluateObject = (evaluation: Evaluation) =>
    evaluate({ ...evaluation, returnByValue: false }).pipe(
      Effect.flatMap((remote) =>
        Effect.fromOption(Option.fromUndefinedOr(remote.objectId), () =>
          InstrumentationFailed.make({
            operation: evaluation.operation,
            detail: `expected an object, got ${display(remote)}`,
          }),
        ),
      ),
    )

  const evaluateVariables = (evaluation: Evaluation) => evaluateObject(evaluation).pipe(Effect.flatMap(children))

  const call = (method: string, params: Schema.JsonObject = {}) =>
    connection.send(method, params, Acknowledged).pipe(Effect.asVoid)

  const enableWebKitDebugger = call("Debugger.enable").pipe(
    Effect.catchReason(
      "InspectorError",
      "InspectorCommandFailed",
      (failure, error): Effect.Effect<never, DebuggerAlreadyAttached | InspectorClient.InspectorError> =>
        Option.contains(failure.detail, webKitDebuggerTaken)
          ? Effect.fail(DebuggerAlreadyAttached.make({}))
          : Effect.fail(error),
    ),
  )

  const topFrameLocation = (callFrames: ReadonlyArray<{ readonly location: InspectorClient.ScriptPosition }>) =>
    Ref.get(scriptPaths).pipe(
      Effect.map((known) =>
        Option.gen(function* () {
          const { location } = yield* Array.head(callFrames)
          const path = yield* HashMap.get(known, location.scriptId)

          return { path, line: location.lineNumber + 1, column: (location.columnNumber ?? 0) + 1 }
        }),
      ),
    )

  yield* events.pipe(
    Stream.runForEach((event) =>
      InspectorClient.InspectorEvent.match(event, {
        "Debugger.paused": (paused) =>
          topFrameLocation(paused.params.callFrames).pipe(
            Effect.flatMap((maybeLocation) =>
              SubscriptionRef.set(
                state,
                DebuggeeState.Paused({ reason: paused.params.reason, location: maybeLocation }),
              ),
            ),
          ),
        "Debugger.resumed": () =>
          SubscriptionRef.set(state, DebuggeeState.Running()).pipe(
            Effect.andThen(call("Runtime.releaseObjectGroup", { objectGroup })),
          ),
        "Debugger.scriptParsed": (scriptParsed) =>
          Option.match(pathOfScriptUrl(scriptParsed.params.url), {
            onNone: () => Effect.void,
            onSome: (path) => Ref.update(scriptPaths, HashMap.set(scriptParsed.params.scriptId, path)),
          }),
      }).pipe(Effect.catch((error) => Effect.logWarning("EffectDebugger could not track a debugger event", error))),
    ),
    Effect.ensuring(SubscriptionRef.set(state, DebuggeeState.Detached())),
    Effect.forkScoped,
  )

  const installed = yield* evaluateValue({
    operation: "install",
    expression: instrumentationSource,
    schema: InstallOutcome,
  })

  yield* Match.valueTags(installed, {
    Installed: () => Effect.void,
    AlreadyInstalled: () => Effect.void,
    Incompatible: (incompatible) =>
      Effect.fail(
        InstrumentationConflict.make({
          reason: ForeignInstrumentation.make({ owner: incompatible.owner, version: incompatible.version }),
        }),
      ),
    FiberHookTaken: () => Effect.fail(InstrumentationConflict.make({ reason: CurrentFiberHookTaken.make({}) })),
  })

  yield* Match.value(connection.dialect).pipe(
    Match.when("Cdp", () =>
      Effect.all([call("Debugger.enable"), call("Runtime.runIfWaitingForDebugger")], { concurrency: 1, discard: true }),
    ),
    Match.when("WebKit", () =>
      Effect.all(
        [
          call("Inspector.enable"),
          enableWebKitDebugger,
          call("Debugger.setBreakpointsActive", { active: true }),
          call("Debugger.setPauseOnDebuggerStatements", { enabled: true }),
          call("Inspector.initialized"),
        ],
        { concurrency: 1, discard: true },
      ),
    ),
    Match.exhaustive,
  )

  const setPauseOnDefects = (enabled: boolean) =>
    evaluateValue({
      operation: "setPauseOnDefects",
      expression: `${instrumentationApi}.setPauseOnDefects(${enabled})`,
      schema: Schema.Boolean,
    })

  yield* Effect.addFinalizer(() =>
    setPauseOnDefects(false).pipe(
      Effect.timeout("1 second"),
      Effect.ignore({ log: "Debug", message: "Turning pause on defects off failed" }),
    ),
  )

  const evaluateEach = Effect.fnUntraced(function* <A>(evaluation: Evaluation & { readonly entry: Schema.Decoder<A> }) {
    const { operation, expression, entry } = evaluation
    const values = yield* evaluateValue({ operation, expression, schema: Schema.Array(Schema.Json) })

    const maybeEntries = yield* Effect.forEach(
      values,
      (value, index) =>
        Function.pipe(
          value,
          Schema.decodeEffect(entry),
          Effect.map((decoded) => Option.some({ decoded, index })),
          Effect.catchTags({
            SchemaError: (error) =>
              Effect.logWarning("EffectDebugger skipped an unreadable entry", error).pipe(
                Effect.annotateLogs({ "debugger.operation": operation, "debugger.entryIndex": index }),
                Effect.as(Option.none()),
              ),
          }),
        ),
      { concurrency: 1 },
    )

    return Array.getSomes(maybeEntries)
  })

  const spanStack = Effect.gen(function* () {
    const records = yield* evaluateEach({
      operation: "spanStack",
      expression: `${instrumentationApi}.spanStack()`,
      entry: SpanRecord,
    })

    return yield* Effect.forEach(
      records,
      (record) =>
        Match.valueTags(record.decoded, {
          ExternalSpan: (span) =>
            Effect.succeed(SpanFrame.ExternalSpan({ spanId: span.spanId, traceId: span.traceId })),
          Span: (span) =>
            evaluateVariables({
              operation: "spanAttributes",
              expression: `${instrumentationApi}.spanAttributes(${record.index})`,
            }).pipe(
              Effect.map((attributes) =>
                SpanFrame.Span({
                  spanId: span.spanId,
                  traceId: span.traceId,
                  name: span.name,
                  location: span.location,
                  attributes,
                }),
              ),
            ),
        }),
      { concurrency: 1 },
    )
  })

  const fibers = Effect.gen(function* () {
    const records = yield* evaluateEach({
      operation: "fibers",
      expression: `${instrumentationApi}.fibers()`,
      entry: FiberRecord,
    })

    const spanAttributes = yield* evaluateVariables({
      operation: "fiberSpanAttributes",
      expression: `${instrumentationApi}.fiberSpanAttributes()`,
    })

    const attributesOf = (fiberId: FiberId): Effect.Effect<ReadonlyArray<Variable>, DebuggerError> =>
      Function.pipe(
        spanAttributes,
        Array.findFirst((variable) => variable.name === `${fiberId}`),
        Option.match({
          onNone: () => Effect.succeed([]),
          onSome: (variable) =>
            RemoteValue.$match(variable.value, {
              Primitive: () => Effect.succeed([]),
              Reference: (reference) => children(reference.objectId),
            }),
        }),
      )

    return yield* Effect.forEach(
      records,
      (record) => attributesOf(record.decoded.id).pipe(Effect.map((attributes) => ({ ...record.decoded, attributes }))),
      { concurrency: attributeReads },
    )
  })

  const interruptFiber = Effect.fn("EffectDebugger.interruptFiber")(function* (fiberId: FiberId) {
    yield* Effect.annotateCurrentSpan({ "debugger.fiberId": fiberId })

    yield* evaluateValue({
      operation: "interruptFiber",
      expression: `${instrumentationApi}.interruptFiber(${fiberId})`,
      schema: Schema.Boolean,
    }).pipe(
      Effect.filterOrFail(
        (interrupted) => interrupted,
        () => FiberNotFound.make({ fiberId }),
      ),
    )
  })

  const expand = Effect.fn("EffectDebugger.children")(function* (objectId: RemoteObjectId) {
    yield* Effect.annotateCurrentSpan({ "debugger.objectId": objectId })

    return yield* children(objectId)
  })

  const takePauseReveal = Effect.gen(function* () {
    const reveal = yield* evaluateObject({
      operation: "takePauseReveal",
      expression: `${instrumentationApi}.takeReveal()`,
    }).pipe(Effect.flatMap(properties))

    const field = (name: string) =>
      Array.findFirst(reveal, (descriptor) => descriptor.name === name).pipe(
        Option.flatMapNullishOr((descriptor) => descriptor.value),
      )

    const maybeLocation = yield* field("location").pipe(
      Option.flatMapNullishOr((remote) => remote.value),
      Option.getOrUndefined,
      Schema.decodeUnknownEffect(RevealLocation),
      Effect.mapError((error) => InstrumentationFailed.make({ operation: "takePauseReveal", detail: error.message })),
    )

    const values = yield* field("values").pipe(
      Option.flatMapNullishOr((remote) => remote.objectId),
      Effect.fromOption(() =>
        InstrumentationFailed.make({ operation: "takePauseReveal", detail: "the reveal has no values" }),
      ),
      Effect.flatMap(children),
    )

    return { location: maybeLocation, values } satisfies PauseReveal
  })

  return {
    dialect: connection.dialect,
    state: SubscriptionRef.changes(state).pipe(Stream.takeUntil(DebuggeeState.$is("Detached"))),
    pause: call("Debugger.pause").pipe(Effect.withSpan("EffectDebugger.pause")),
    resume: call("Debugger.resume").pipe(Effect.withSpan("EffectDebugger.resume")),
    context: evaluateVariables({ operation: "context", expression: `${instrumentationApi}.context()` }).pipe(
      Effect.withSpan("EffectDebugger.context"),
    ),
    spanStack: spanStack.pipe(Effect.withSpan("EffectDebugger.spanStack")),
    fibers: fibers.pipe(Effect.withSpan("EffectDebugger.fibers")),
    children: expand,
    interruptFiber,
    pauseOnDefects: evaluateValue({
      operation: "pauseOnDefects",
      expression: `${instrumentationApi}.pauseOnDefects()`,
      schema: Schema.Boolean,
    }).pipe(Effect.withSpan("EffectDebugger.pauseOnDefects")),
    setPauseOnDefects: (enabled) =>
      setPauseOnDefects(enabled).pipe(
        Effect.withSpan("EffectDebugger.setPauseOnDefects", { attributes: { "debugger.enabled": enabled } }),
      ),
    takePauseReveal: takePauseReveal.pipe(Effect.withSpan("EffectDebugger.takePauseReveal")),
  } satisfies DebugSession
})

export class EffectDebugger extends Context.Service<
  EffectDebugger,
  {
    /**
     * Shares the runtime's current-fiber hook with any tool that installed it as a configurable accessor, and fails
     * with `CurrentFiberHookTaken` when the hook cannot be redefined. The VS Code Effect extension cannot instrument a
     * process after this debugger has, because its interceptor rejects an existing accessor.
     */
    readonly attach: (
      url: InspectorClient.InspectorUrl,
    ) => Effect.Effect<DebugSession, DebuggerError | InstrumentationConflict | DebuggerAlreadyAttached, Scope.Scope>
  }
>()("@markvella/efftui/debugger/EffectDebugger") {}

export const effectDebuggerLayer = Layer.effect(
  EffectDebugger,
  Effect.gen(function* () {
    const inspector = yield* InspectorClient.InspectorClient

    const attach = Effect.fn("EffectDebugger.attach")(function* (url: InspectorClient.InspectorUrl) {
      const connection = yield* inspector.connect(url)

      return yield* makeSession(connection)
    })

    return EffectDebugger.of({ attach })
  }),
).pipe(Layer.provide(InspectorClient.inspectorClientLayer))
