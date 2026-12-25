import * as Array from "effect/Array"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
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

import { InspectorClient, inspectorClientLayer, InspectorEvent } from "./InspectorClient.ts"
import type { Dialect, InspectorConnection, InspectorError, InspectorUrl, ScriptPosition } from "./InspectorClient.ts"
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

export type DebuggerError = InspectorError | InstrumentationFailed

export class ForeignInstrumentation extends Schema.TaggedError<
  ForeignInstrumentation,
  { readonly brand: unique symbol }
>()("ForeignInstrumentation", {
  owner: Schema.Option(Schema.String),
  version: Schema.Option(Schema.Finite),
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

export const FiberId = Schema.Int.pipe(Schema.brand("FiberId"))

export type FiberId = typeof FiberId.Type

export class FiberNotFound extends Schema.TaggedError<FiberNotFound, { readonly brand: unique symbol }>()(
  "FiberNotFound",
  { fiberId: FiberId },
) {
  override get message() {
    return `fiber #${this.fiberId} is not in the debugger's tracked fibers; refresh the fiber list before choosing a fiber to interrupt`
  }
}

export const RemoteObjectId = Schema.String.pipe(Schema.brand("RemoteObjectId"))

export type RemoteObjectId = typeof RemoteObjectId.Type

export const FiberRecord = Schema.Struct({
  id: FiberId,
  current: Schema.Boolean,
  interruptible: Schema.Boolean,
  interrupted: Schema.Boolean,
  children: Schema.Array(FiberId),
  firstSeenAt: Schema.DateTimeUtcFromMillis,
  seenFor: Schema.DurationFromMillis,
  span: Schema.OptionFromNullOr(Schema.String),
  location: Schema.OptionFromNullOr(SourceLocation),
})

export type FiberRecord = typeof FiberRecord.Type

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
  readonly dialect: Dialect
  /** Emits the current state on subscription, then every transition. */
  readonly state: Stream.Stream<DebuggeeState>
  readonly pause: Effect.Effect<void, InspectorError>
  readonly resume: Effect.Effect<void, InspectorError>
  /** Services of the fiber running at the pause, or of the dying fiber at a defect pause; empty outside any fiber. */
  readonly context: Effect.Effect<ReadonlyArray<Variable>, DebuggerError>
  /** Innermost span first, for the same fiber as `context`; at a defect pause, spans the dying fiber opened have already ended. */
  readonly spanStack: Effect.Effect<ReadonlyArray<SpanFrame>, DebuggerError>
  readonly fibers: Effect.Effect<ReadonlyArray<FiberInfo>, DebuggerError>
  /** Expands a reference captured during the current pause; references are released when the debuggee resumes. */
  readonly children: (objectId: RemoteObjectId) => Effect.Effect<ReadonlyArray<Variable>, InspectorError>
  readonly interruptFiber: (fiberId: FiberId) => Effect.Effect<void, DebuggerError | FiberNotFound>
  readonly pauseOnDefects: Effect.Effect<boolean, DebuggerError>
  /**
   * The setting belongs to the debuggee, so every attached session shares it and detaching any session turns it off.
   * Each arming pauses at most once per defect value, so a reused defect object pauses again only after re-arming.
   */
  readonly setPauseOnDefects: (enabled: boolean) => Effect.Effect<boolean, DebuggerError>
  readonly takePauseReveal: Effect.Effect<PauseReveal, DebuggerError>
}

const RemoteObject = Schema.Struct({
  type: Schema.String,
  description: Schema.optionalKey(Schema.String),
  value: Schema.optionalKey(Schema.Json),
  unserializableValue: Schema.optionalKey(Schema.String),
  objectId: Schema.optionalKey(RemoteObjectId),
})

type RemoteObject = typeof RemoteObject.Type

const EvaluateReply = Schema.Struct({
  result: RemoteObject,
  wasThrown: Schema.optionalKey(Schema.Boolean),
  exceptionDetails: Schema.optionalKey(
    Schema.Struct({ text: Schema.String, exception: Schema.optionalKey(RemoteObject) }),
  ),
})

type EvaluateReply = typeof EvaluateReply.Type

const PropertyDescriptor = Schema.Struct({
  name: Schema.String,
  value: Schema.optionalKey(RemoteObject),
})

type PropertyDescriptor = typeof PropertyDescriptor.Type

const CdpProperties = Schema.Struct({ result: Schema.Array(PropertyDescriptor) })

const WebKitProperties = Schema.Struct({ properties: Schema.Array(PropertyDescriptor) })

const Acknowledged = Schema.Struct({})

const InstallOutcome = Schema.Union([
  Schema.TaggedStruct("Installed", {}),
  Schema.TaggedStruct("AlreadyInstalled", {}),
  Schema.TaggedStruct("Incompatible", {
    owner: Schema.OptionFromNullOr(Schema.String),
    version: Schema.OptionFromNullOr(Schema.Finite),
  }),
  Schema.TaggedStruct("FiberHookTaken", {}),
])

const SpanRecord = Schema.Union([
  Schema.TaggedStruct("Span", {
    spanId: Schema.String,
    traceId: Schema.String,
    name: Schema.String,
    location: Schema.OptionFromNullOr(SourceLocation),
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
  Array.flatMap(descriptors, (descriptor) =>
    descriptor.name !== webKitPrototypeProperty && descriptor.value !== undefined
      ? [{ name: descriptor.name, value: toRemoteValue(descriptor.value) }]
      : [],
  )

const cdpThrown = (reply: EvaluateReply): Option.Option<string> =>
  Option.map(Option.fromNullishOr(reply.exceptionDetails), (details) => details.exception?.description ?? details.text)

const webKitThrown = (reply: EvaluateReply): Option.Option<string> =>
  reply.wasThrown === true ? Option.some(display(reply.result)) : Option.none()

const thrownMessage = (reply: EvaluateReply): Option.Option<string> =>
  Option.orElse(cdpThrown(reply), () => webKitThrown(reply))

const makeSession = Effect.fnUntraced(function* (connection: InspectorConnection) {
  const events = yield* connection.subscribe
  const state = yield* SubscriptionRef.make<DebuggeeState>(DebuggeeState.Running())
  const scriptPaths = yield* Ref.make(HashMap.empty<string, string>())

  const evaluate = Effect.fnUntraced(function* (operation: string, expression: string, returnByValue: boolean) {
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

  const evaluateValue = <A>(operation: string, expression: string, schema: Schema.Decoder<A>) =>
    evaluate(operation, expression, true).pipe(
      Effect.flatMap((remote) =>
        Schema.decodeEffect(schema)(remote.value).pipe(
          Effect.mapError((error) => InstrumentationFailed.make({ operation, detail: error.message })),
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

  const evaluateObject = Effect.fnUntraced(function* (
    operation: string,
    expression: string,
  ): Effect.fn.Return<RemoteObjectId, DebuggerError> {
    const remote = yield* evaluate(operation, expression, false)

    if (remote.objectId === undefined) {
      return yield* InstrumentationFailed.make({ operation, detail: `expected an object, got ${display(remote)}` })
    }

    return remote.objectId
  })

  const evaluateVariables = (operation: string, expression: string) =>
    evaluateObject(operation, expression).pipe(Effect.flatMap(children))

  const call = (method: string, params: Schema.JsonObject = {}) =>
    connection.send(method, params, Acknowledged).pipe(Effect.asVoid)

  const enableWebKitDebugger = call("Debugger.enable").pipe(
    Effect.catchReason(
      "InspectorError",
      "InspectorCommandFailed",
      (failure, error): Effect.Effect<never, DebuggerAlreadyAttached | InspectorError> =>
        Option.contains(failure.detail, webKitDebuggerTaken)
          ? Effect.fail(DebuggerAlreadyAttached.make({}))
          : Effect.fail(error),
    ),
  )

  const topFrameLocation = (callFrames: ReadonlyArray<{ readonly location: ScriptPosition }>) =>
    Ref.get(scriptPaths).pipe(
      Effect.map((known) =>
        Array.head(callFrames).pipe(
          Option.flatMap(({ location }) =>
            HashMap.get(known, location.scriptId).pipe(
              Option.map((path) => ({ path, line: location.lineNumber + 1, column: (location.columnNumber ?? 0) + 1 })),
            ),
          ),
        ),
      ),
    )

  yield* events.pipe(
    Stream.runForEach((event) =>
      InspectorEvent.match(event, {
        "Debugger.paused": ({ params }) =>
          topFrameLocation(params.callFrames).pipe(
            Effect.flatMap((location) =>
              SubscriptionRef.set(state, DebuggeeState.Paused({ reason: params.reason, location })),
            ),
          ),
        "Debugger.resumed": () =>
          SubscriptionRef.set(state, DebuggeeState.Running()).pipe(
            Effect.andThen(call("Runtime.releaseObjectGroup", { objectGroup })),
          ),
        "Debugger.scriptParsed": ({ params }) =>
          Option.match(pathOfScriptUrl(params.url), {
            onNone: () => Effect.void,
            onSome: (path) => Ref.update(scriptPaths, HashMap.set(params.scriptId, path)),
          }),
      }).pipe(Effect.catch((error) => Effect.logWarning("EffectDebugger could not track a debugger event", error))),
    ),
    Effect.ensuring(SubscriptionRef.set(state, DebuggeeState.Detached())),
    Effect.forkScoped,
  )

  const installed = yield* evaluateValue("install", instrumentationSource, InstallOutcome)

  yield* Match.valueTags(installed, {
    Installed: () => Effect.void,
    AlreadyInstalled: () => Effect.void,
    Incompatible: ({ owner, version }) =>
      Effect.fail(InstrumentationConflict.make({ reason: ForeignInstrumentation.make({ owner, version }) })),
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
    evaluateValue("setPauseOnDefects", `${instrumentationApi}.setPauseOnDefects(${enabled})`, Schema.Boolean)

  yield* Effect.addFinalizer(() => setPauseOnDefects(false).pipe(Effect.timeout("1 second"), Effect.ignore))

  const evaluateEach = Effect.fnUntraced(function* <A>(
    operation: string,
    expression: string,
    record: Schema.Decoder<A>,
  ) {
    const values = yield* evaluateValue(operation, expression, Schema.Array(Schema.Json))

    const decoded = yield* Effect.forEach(
      values,
      (value, index) =>
        Schema.decodeEffect(record)(value).pipe(
          Effect.map((entry) => Option.some({ decoded: entry, index })),
          Effect.catchTag("SchemaError", (error) =>
            Effect.logWarning("EffectDebugger skipped an unreadable entry", error).pipe(
              Effect.annotateLogs({ "debugger.operation": operation, "debugger.entryIndex": index }),
              Effect.as(Option.none()),
            ),
          ),
        ),
      { concurrency: 1 },
    )

    return Array.getSomes(decoded)
  })

  const spanStack = Effect.gen(function* () {
    const records = yield* evaluateEach("spanStack", `${instrumentationApi}.spanStack()`, SpanRecord)

    return yield* Effect.forEach(
      records,
      ({ decoded, index }) =>
        Match.valueTags(decoded, {
          ExternalSpan: (span) =>
            Effect.succeed(SpanFrame.ExternalSpan({ spanId: span.spanId, traceId: span.traceId })),
          Span: (span) =>
            evaluateVariables("spanAttributes", `${instrumentationApi}.spanAttributes(${index})`).pipe(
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
    const records = yield* evaluateEach("fibers", `${instrumentationApi}.fibers()`, FiberRecord)

    const spanAttributes = yield* evaluateVariables(
      "fiberSpanAttributes",
      `${instrumentationApi}.fiberSpanAttributes()`,
    )

    const attributesOf = (fiberId: FiberId): Effect.Effect<ReadonlyArray<Variable>, DebuggerError> =>
      Option.match(
        Array.findFirst(spanAttributes, ({ name }) => name === `${fiberId}`),
        {
          onNone: () => Effect.succeed([]),
          onSome: ({ value }) =>
            RemoteValue.$match(value, {
              Primitive: () => Effect.succeed([]),
              Reference: ({ objectId }) => children(objectId),
            }),
        },
      )

    return yield* Effect.forEach(
      records,
      ({ decoded: fiber }) => attributesOf(fiber.id).pipe(Effect.map((attributes) => ({ ...fiber, attributes }))),
      { concurrency: attributeReads },
    )
  })

  const interruptFiber = Effect.fn("EffectDebugger.interruptFiber")(function* (fiberId: FiberId) {
    yield* Effect.annotateCurrentSpan({ "debugger.fiberId": fiberId })

    const interrupted = yield* evaluateValue(
      "interruptFiber",
      `${instrumentationApi}.interruptFiber(${fiberId})`,
      Schema.Boolean,
    )

    if (!interrupted) {
      return yield* FiberNotFound.make({ fiberId })
    }
  })

  const expand = Effect.fn("EffectDebugger.children")(function* (objectId: RemoteObjectId) {
    yield* Effect.annotateCurrentSpan({ "debugger.objectId": objectId })

    return yield* children(objectId)
  })

  const takePauseReveal = Effect.gen(function* () {
    const reveal = yield* evaluateObject("takePauseReveal", `${instrumentationApi}.takeReveal()`).pipe(
      Effect.flatMap(properties),
    )

    const field = (name: string) =>
      Array.findFirst(reveal, (descriptor) => descriptor.name === name).pipe(
        Option.flatMapNullishOr((descriptor) => descriptor.value),
      )

    const location = yield* field("location").pipe(
      Option.flatMapNullishOr((remote) => remote.value),
      Option.getOrUndefined,
      Schema.decodeUnknownEffect(RevealLocation),
      Effect.mapError((error) => InstrumentationFailed.make({ operation: "takePauseReveal", detail: error.message })),
    )

    const values = yield* field("values").pipe(
      Option.flatMapNullishOr((remote) => remote.objectId),
      Option.match({
        onNone: () =>
          Effect.fail(InstrumentationFailed.make({ operation: "takePauseReveal", detail: "the reveal has no values" })),
        onSome: children,
      }),
    )

    return { location, values } satisfies PauseReveal
  })

  return {
    dialect: connection.dialect,
    state: SubscriptionRef.changes(state).pipe(Stream.takeUntil(DebuggeeState.$is("Detached"))),
    pause: call("Debugger.pause").pipe(Effect.withSpan("EffectDebugger.pause")),
    resume: call("Debugger.resume").pipe(Effect.withSpan("EffectDebugger.resume")),
    context: evaluateVariables("context", `${instrumentationApi}.context()`).pipe(
      Effect.withSpan("EffectDebugger.context"),
    ),
    spanStack: spanStack.pipe(Effect.withSpan("EffectDebugger.spanStack")),
    fibers: fibers.pipe(Effect.withSpan("EffectDebugger.fibers")),
    children: expand,
    interruptFiber,
    pauseOnDefects: evaluateValue("pauseOnDefects", `${instrumentationApi}.pauseOnDefects()`, Schema.Boolean).pipe(
      Effect.withSpan("EffectDebugger.pauseOnDefects"),
    ),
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
      url: InspectorUrl,
    ) => Effect.Effect<DebugSession, DebuggerError | InstrumentationConflict | DebuggerAlreadyAttached, Scope.Scope>
  }
>()("@markvella/efftui/debugger/EffectDebugger") {}

export const effectDebuggerLayer = Layer.effect(
  EffectDebugger,
  Effect.gen(function* () {
    const inspector = yield* InspectorClient

    const attach = Effect.fn("EffectDebugger.attach")(function* (url: InspectorUrl) {
      const connection = yield* inspector.connect(url)

      return yield* makeSession(connection)
    })

    return EffectDebugger.of({ attach })
  }),
).pipe(Layer.provide(inspectorClientLayer))
