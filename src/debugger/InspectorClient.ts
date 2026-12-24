import * as Array from "effect/Array"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Match from "effect/Match"
import * as MutableHashMap from "effect/MutableHashMap"
import * as Option from "effect/Option"
import * as PubSub from "effect/PubSub"
import * as Random from "effect/Random"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import type * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as Socket from "effect/socket/Socket"

import { layerWebSocketConstructor } from "@efftui/devtools/bun-websocket-client.ts"

export class InspectorConnectFailed extends Schema.TaggedError<
  InspectorConnectFailed,
  { readonly brand: unique symbol }
>()("InspectorConnectFailed", {
  url: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message() {
    return `could not connect to the inspector at ${this.url}; check that the program is running and that this is its current inspector URL`
  }
}

export class InspectorDisconnected extends Schema.TaggedError<
  InspectorDisconnected,
  { readonly brand: unique symbol }
>()("InspectorDisconnected", {
  method: Schema.String,
  cause: Schema.Option(Socket.SocketError),
}) {
  override get message() {
    return `the debuggee disconnected during ${this.method}`
  }
}

export class InspectorCommandFailed extends Schema.TaggedError<
  InspectorCommandFailed,
  { readonly brand: unique symbol }
>()("InspectorCommandFailed", {
  method: Schema.String,
  code: Schema.Option(Schema.Int),
  detail: Schema.Option(Schema.String),
}) {
  override get message() {
    const code = Option.match(this.code, { onNone: () => "", onSome: (value) => ` (code ${value})` })

    return `${this.method} was refused${code}: ${Option.getOrElse(this.detail, () => "no reason given")}`
  }
}

/** The request was written and no reply came within `timeout`, so whether the debuggee acted on it is unknown. */
export class InspectorTimedOut extends Schema.TaggedError<InspectorTimedOut, { readonly brand: unique symbol }>()(
  "InspectorTimedOut",
  {
    method: Schema.String,
    timeout: Schema.Duration,
  },
) {
  override get message() {
    return `${this.method} got no answer within ${Duration.format(this.timeout)}; whether the debuggee acted on the request is unknown`
  }
}

export class InspectorUnresponsive extends Schema.TaggedError<
  InspectorUnresponsive,
  { readonly brand: unique symbol }
>()("InspectorUnresponsive", {
  url: Schema.String,
  timeout: Schema.Duration,
}) {
  override get message() {
    return `the debuggee at ${this.url} did not answer within ${Duration.format(this.timeout)} (another debugger may be holding it paused)`
  }
}

export class InspectorResponseInvalid extends Schema.TaggedError<
  InspectorResponseInvalid,
  { readonly brand: unique symbol }
>()("InspectorResponseInvalid", { method: Schema.String, cause: Schema.Defect() }) {
  override get message() {
    return `the reply to ${this.method} could not be read; whether the debuggee acted on the request is unknown`
  }
}

export class InspectorError extends Schema.TaggedError<InspectorError, { readonly brand: unique symbol }>()(
  "InspectorError",
  {
    reason: Schema.Union([
      InspectorConnectFailed,
      InspectorDisconnected,
      InspectorCommandFailed,
      InspectorTimedOut,
      InspectorUnresponsive,
      InspectorResponseInvalid,
    ]),
  },
) {
  override get message() {
    return this.reason.message
  }

  override get cause() {
    return Match.valueTags(this.reason, {
      InspectorConnectFailed: ({ cause }) => cause,
      InspectorDisconnected: ({ cause }) => Option.getOrUndefined(cause),
      InspectorCommandFailed: () => undefined,
      InspectorTimedOut: () => undefined,
      InspectorUnresponsive: () => undefined,
      InspectorResponseInvalid: ({ cause }) => cause,
    })
  }
}

export const InspectorUrl = Schema.URLFromString.pipe(
  Schema.check(
    Schema.makeFilter(
      (url: URL) => url.protocol === "ws:" || url.protocol === "wss:" || "expected a ws:// or wss:// inspector URL",
    ),
  ),
  Schema.brand("InspectorUrl"),
)

export type InspectorUrl = typeof InspectorUrl.Type

export const Dialect = Schema.Literals(["Cdp", "WebKit"])

export type Dialect = typeof Dialect.Type

const ScriptPosition = Schema.Struct({
  scriptId: Schema.String,
  lineNumber: Schema.Int,
  columnNumber: Schema.optionalKey(Schema.Int),
})

export type ScriptPosition = typeof ScriptPosition.Type

const CallFrame = Schema.Struct({ functionName: Schema.String, location: ScriptPosition })

const DebuggerPaused = Schema.Struct({
  _tag: Schema.tagDefaultOmit("DebuggerPaused"),
  method: Schema.Literal("Debugger.paused"),
  params: Schema.Struct({ reason: Schema.String, callFrames: Schema.Array(CallFrame) }),
})

const DebuggerResumed = Schema.Struct({
  _tag: Schema.tagDefaultOmit("DebuggerResumed"),
  method: Schema.Literal("Debugger.resumed"),
})

const ScriptParsed = Schema.Struct({
  _tag: Schema.tagDefaultOmit("ScriptParsed"),
  method: Schema.Literal("Debugger.scriptParsed"),
  params: Schema.Struct({ scriptId: Schema.String, url: Schema.String }),
})

export type InspectorEvent = typeof DebuggerPaused.Type | typeof DebuggerResumed.Type | typeof ScriptParsed.Type

const handledEvents: ReadonlyArray<string> = [
  DebuggerPaused.fields.method.literal,
  DebuggerResumed.fields.method.literal,
  ScriptParsed.fields.method.literal,
]

const UnhandledEvent = Schema.Struct({
  _tag: Schema.tagDefaultOmit("UnhandledEvent"),
  method: Schema.String.pipe(
    Schema.check(
      Schema.makeFilter((method: string) => !Array.contains(handledEvents, method) || "expected an unhandled event"),
    ),
  ),
})

const CommandSucceeded = Schema.Struct({
  _tag: Schema.tagDefaultOmit("CommandSucceeded"),
  id: Schema.Int,
  result: Schema.optionalKey(Schema.Json),
  error: Schema.optionalKey(Schema.Never),
})

const CommandRejected = Schema.Struct({
  _tag: Schema.tagDefaultOmit("CommandRejected"),
  id: Schema.Int,
  error: Schema.Struct({ code: Schema.optionalKey(Schema.Int), message: Schema.optionalKey(Schema.String) }),
})

type Reply = typeof CommandSucceeded.Type | typeof CommandRejected.Type

const Incoming = Schema.fromJsonString(
  Schema.Union([CommandRejected, CommandSucceeded, DebuggerPaused, DebuggerResumed, ScriptParsed, UnhandledEvent]),
)

const Outgoing = Schema.fromJsonString(Schema.Struct({ id: Schema.Int, method: Schema.String, params: Schema.Json }))

const RuntimeIsBun = Schema.Struct({ result: Schema.Struct({ value: Schema.Boolean }) })

export type InspectorConnection = {
  readonly dialect: Dialect
  readonly send: <A>(
    method: string,
    params: Schema.JsonObject,
    result: Schema.Decoder<A>,
  ) => Effect.Effect<A, InspectorError>
  readonly subscribe: Effect.Effect<Stream.Stream<InspectorEvent>, never, Scope.Scope>
}

export type ConnectOptions = {
  readonly requestTimeout?: Duration.Duration
  /** How long the first request may wait; a Bun debuggee held paused by another debugger never answers it. */
  readonly handshakeTimeout?: Duration.Duration
}

const defaultRequestTimeout = Duration.seconds(10)

const defaultHandshakeTimeout = Duration.seconds(3)

const requestIdSpan = 2 ** 30

const disconnected = (method: string, cause: Option.Option<Socket.SocketError>) =>
  InspectorError.make({ reason: InspectorDisconnected.make({ method, cause }) })

export class InspectorClient extends Context.Service<
  InspectorClient,
  {
    readonly connect: (
      url: InspectorUrl,
      options?: ConnectOptions,
    ) => Effect.Effect<InspectorConnection, InspectorError, Scope.Scope>
  }
>()("efftui/debugger/InspectorClient") {
  static readonly layer = Layer.effect(
    InspectorClient,
    Effect.gen(function* () {
      const webSocketConstructor = yield* Socket.WebSocketConstructor

      const connect = Effect.fn("InspectorClient.connect")(function* (url: InspectorUrl, options?: ConnectOptions) {
        const requestTimeout = options?.requestTimeout ?? defaultRequestTimeout
        const handshakeTimeout = options?.handshakeTimeout ?? defaultHandshakeTimeout

        const socket = yield* Socket.makeWebSocket(url.href, { openTimeout: "5 seconds" }).pipe(
          Effect.provideService(Socket.WebSocketConstructor, webSocketConstructor),
        )

        const pull = yield* Socket.readerString(socket).pipe(
          Effect.mapError((cause) =>
            InspectorError.make({ reason: InspectorConnectFailed.make({ url: url.href, cause }) }),
          ),
        )

        const writer = yield* socket.writer

        const pending = MutableHashMap.empty<number, Deferred.Deferred<Reply>>()
        const events = yield* PubSub.unbounded<InspectorEvent>()
        const closed = yield* Deferred.make<Option.Option<Socket.SocketError>>()
        const firstId = yield* Random.nextIntBetween(1, requestIdSpan)
        const lastId = yield* Ref.make(firstId - 1)

        const settle = (reply: Reply) =>
          Option.match(MutableHashMap.get(pending, reply.id), {
            onNone: () => Effect.logWarning("InspectorClient received a reply to an unknown request", reply.id),
            onSome: (deferred) => Deferred.succeed(deferred, reply),
          })

        const dispatch = (frame: string) =>
          Schema.decodeEffect(Incoming)(frame).pipe(
            Effect.flatMap((message) =>
              Match.valueTags(message, {
                DebuggerPaused: (event) => PubSub.publish(events, event),
                DebuggerResumed: (event) => PubSub.publish(events, event),
                ScriptParsed: (event) => PubSub.publish(events, event),
                UnhandledEvent: () => Effect.void,
                CommandSucceeded: settle,
                CommandRejected: settle,
              }),
            ),
            Effect.catchTag("SchemaError", (error) =>
              Effect.logWarning("InspectorClient dropped an unreadable frame", error),
            ),
          )

        yield* pull.pipe(
          Effect.flatMap(Effect.forEach(dispatch, { discard: true })),
          Effect.forever,
          Effect.catchTag("SocketError", (error) =>
            Effect.logDebug("InspectorClient socket closed", error).pipe(
              Effect.andThen(Deferred.succeed(closed, Option.some(error))),
            ),
          ),
          Effect.ensuring(Deferred.succeed(closed, Option.none()).pipe(Effect.andThen(PubSub.shutdown(events)))),
          Effect.forkScoped,
        )

        const request = Effect.fn("InspectorClient.request")(function* <A>(
          method: string,
          params: Schema.JsonObject,
          result: Schema.Decoder<A>,
          timeout: Duration.Duration,
        ) {
          const id = yield* Ref.updateAndGet(lastId, (n) => n + 1)
          yield* Effect.annotateCurrentSpan({ "inspector.method": method, "inspector.id": id })

          const frame = yield* Schema.encodeEffect(Outgoing)({ id, method, params }).pipe(Effect.orDie)

          const awaitReply = (deferred: Deferred.Deferred<Reply>) =>
            Deferred.await(deferred).pipe(
              Effect.timeoutOrElse({
                duration: timeout,
                orElse: () => Effect.fail(InspectorError.make({ reason: InspectorTimedOut.make({ method, timeout }) })),
              }),
            )

          const reply = yield* Effect.acquireUseRelease(
            Deferred.make<Reply>().pipe(
              Effect.tap((deferred) => Effect.sync(() => MutableHashMap.set(pending, id, deferred))),
            ),
            (deferred) =>
              writer.write(frame).pipe(
                Effect.mapError((error) => disconnected(method, Option.some(error))),
                Effect.andThen(awaitReply(deferred)),
                Effect.raceFirst(
                  Deferred.await(closed).pipe(Effect.flatMap((cause) => Effect.fail(disconnected(method, cause)))),
                ),
              ),
            () => Effect.sync(() => MutableHashMap.remove(pending, id)),
          )

          return yield* Match.valueTags(reply, {
            CommandSucceeded: (succeeded) =>
              Schema.decodeEffect(result)(succeeded.result ?? {}).pipe(
                Effect.mapError((cause) =>
                  InspectorError.make({ reason: InspectorResponseInvalid.make({ method, cause }) }),
                ),
              ),
            CommandRejected: ({ error }) =>
              Effect.fail(
                InspectorError.make({
                  reason: InspectorCommandFailed.make({
                    method,
                    code: Option.fromUndefinedOr(error.code),
                    detail: Option.fromUndefinedOr(error.message),
                  }),
                }),
              ),
          })
        })

        const send = <A>(method: string, params: Schema.JsonObject, result: Schema.Decoder<A>) =>
          request(method, params, result, requestTimeout)

        const subscribe = PubSub.subscribe(events).pipe(Effect.map(Stream.fromSubscription))

        const runtime = yield* request(
          "Runtime.evaluate",
          { expression: "globalThis.Bun !== undefined", returnByValue: true },
          RuntimeIsBun,
          handshakeTimeout,
        ).pipe(
          Effect.catchReason("InspectorError", "InspectorTimedOut", () =>
            Effect.fail(
              InspectorError.make({
                reason: InspectorUnresponsive.make({ url: url.href, timeout: handshakeTimeout }),
              }),
            ),
          ),
        )

        const dialect: Dialect = runtime.result.value ? "WebKit" : "Cdp"

        return { dialect, send, subscribe } satisfies InspectorConnection
      })

      return InspectorClient.of({ connect })
    }),
  ).pipe(Layer.provide(layerWebSocketConstructor))
}
