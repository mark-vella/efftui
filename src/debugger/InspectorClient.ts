import * as Array from "effect/Array"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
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
  cause: Socket.SocketError.pipe(Schema.Option),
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
  code: Schema.Int.pipe(Schema.Option),
  detail: Schema.String.pipe(Schema.Option),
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
      InspectorConnectFailed: (failed) => failed.cause,
      InspectorDisconnected: (failed) => Option.getOrUndefined(failed.cause),
      InspectorCommandFailed: () => undefined,
      InspectorTimedOut: () => undefined,
      InspectorUnresponsive: () => undefined,
      InspectorResponseInvalid: (failed) => failed.cause,
    })
  }
}

export type InspectorUrl = typeof InspectorUrl.Type

export const InspectorUrl = Schema.URLFromString.pipe(
  Schema.check(
    Schema.makeFilter(
      (url: URL) => url.protocol === "ws:" || url.protocol === "wss:" || "expected a ws:// or wss:// inspector URL",
    ),
  ),
  Schema.brand("InspectorUrl"),
)

export type Dialect = typeof Dialect.Type

export const Dialect = Schema.Literals(["Cdp", "WebKit"])

export type ScriptPosition = typeof ScriptPosition.Type

const ScriptPosition = Schema.Struct({
  scriptId: Schema.String,
  lineNumber: Schema.Int,
  columnNumber: Schema.Int.pipe(Schema.optionalKey),
})

const CallFrame = Schema.Struct({ functionName: Schema.String, location: ScriptPosition })

const DebuggerPaused = Schema.Struct({
  method: Schema.Literal("Debugger.paused"),
  params: Schema.Struct({ reason: Schema.String, callFrames: Schema.Array(CallFrame) }),
})

const DebuggerResumed = Schema.Struct({
  method: Schema.Literal("Debugger.resumed"),
})

const ScriptParsed = Schema.Struct({
  method: Schema.Literal("Debugger.scriptParsed"),
  params: Schema.Struct({ scriptId: Schema.String, url: Schema.String }),
})

export type InspectorEvent = typeof InspectorEvent.Type

export const InspectorEvent = Schema.Union([DebuggerPaused, DebuggerResumed, ScriptParsed]).pipe(
  Schema.toTaggedUnion("method"),
)

const handledEvents: ReadonlyArray<string> = InspectorEvent.discriminants

const isInspectorEvent = Schema.is(InspectorEvent)

const UnhandledEvent = Schema.Struct({
  method: Schema.String.pipe(
    Schema.check(
      Schema.makeFilter((method: string) => !Array.contains(handledEvents, method) || "expected an unhandled event"),
    ),
  ),
})

const CommandSucceeded = Schema.Struct({
  id: Schema.Int,
  result: Schema.Json.pipe(Schema.optionalKey),
  error: Schema.Never.pipe(Schema.optionalKey),
})

const CommandRejected = Schema.Struct({
  id: Schema.Int,
  error: Schema.Struct({ code: Schema.Int.pipe(Schema.optionalKey), message: Schema.String.pipe(Schema.optionalKey) }),
})

type Reply = typeof Reply.Type

const Reply = Schema.Union([CommandRejected, CommandSucceeded])

const Incoming = Schema.fromJsonString(Schema.Union([Reply, InspectorEvent, UnhandledEvent]))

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
  readonly requestTimeout?: Duration.Duration | undefined
  /** How long the first request may wait; a Bun debuggee held paused by another debugger never answers it. */
  readonly handshakeTimeout?: Duration.Duration | undefined
}

const defaultRequestTimeout = Duration.seconds(10)

const defaultHandshakeTimeout = Duration.seconds(3)

const requestIdSpan = 2 ** 30

const disconnected = (method: string, maybeCause: Option.Option<Socket.SocketError>) =>
  InspectorError.make({ reason: InspectorDisconnected.make({ method, cause: maybeCause }) })

export class InspectorClient extends Context.Service<
  InspectorClient,
  {
    readonly connect: (
      url: InspectorUrl,
      options?: ConnectOptions,
    ) => Effect.Effect<InspectorConnection, InspectorError, Scope.Scope>
  }
>()("@markvella/efftui/debugger/InspectorClient") {}

export const inspectorClientLayer = Layer.effect(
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
        pending.pipe(
          MutableHashMap.get(reply.id),
          Option.match({
            onNone: () => Effect.logWarning("InspectorClient received a reply to an unknown request", reply.id),
            onSome: (deferred) => Deferred.succeed(deferred, reply),
          }),
        )

      const dispatch = (frame: string) =>
        Function.pipe(
          frame,
          Schema.decodeEffect(Incoming),
          Effect.flatMap((message) => {
            if ("id" in message) {
              return settle(message)
            }

            return isInspectorEvent(message) ? PubSub.publish(events, message) : Effect.void
          }),
          Effect.catchTags({
            SchemaError: (error) => Effect.logWarning("InspectorClient dropped an unreadable frame", error),
          }),
        )

      yield* pull.pipe(
        Effect.flatMap(Effect.forEach(dispatch, { discard: true })),
        Effect.forever,
        Effect.catchTags({
          SocketError: (error) =>
            Effect.logDebug("InspectorClient socket closed", error).pipe(
              Effect.andThen(Deferred.succeed(closed, Option.some(error))),
            ),
        }),
        Effect.ensuring(Deferred.succeed(closed, Option.none()).pipe(Effect.andThen(PubSub.shutdown(events)))),
        Effect.forkScoped,
      )

      const request = Effect.fn("InspectorClient.request")(function* <A>(command: {
        readonly method: string
        readonly params: Schema.JsonObject
        readonly result: Schema.Decoder<A>
        readonly timeout: Duration.Duration
      }) {
        const { method, params, result, timeout } = command
        const id = yield* Ref.updateAndGet(lastId, (n) => n + 1)
        yield* Effect.annotateCurrentSpan({ "inspector.method": method, "inspector.id": id })

        const frame = yield* Function.pipe({ id, method, params }, Schema.encodeEffect(Outgoing), Effect.orDie)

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
                Deferred.await(closed).pipe(
                  Effect.flatMap((maybeCause) => Effect.fail(disconnected(method, maybeCause))),
                ),
              ),
            ),
          () => Effect.sync(() => MutableHashMap.remove(pending, id)),
        )

        if (reply.error !== undefined) {
          return yield* InspectorError.make({
            reason: InspectorCommandFailed.make({
              method,
              code: Option.fromUndefinedOr(reply.error.code),
              detail: Option.fromUndefinedOr(reply.error.message),
            }),
          })
        }

        return yield* Function.pipe(
          reply.result ?? {},
          Schema.decodeEffect(result),
          Effect.mapError((cause) => InspectorError.make({ reason: InspectorResponseInvalid.make({ method, cause }) })),
        )
      })

      const send = <A>(method: string, params: Schema.JsonObject, result: Schema.Decoder<A>) =>
        request({ method, params, result, timeout: requestTimeout })

      const subscribe = PubSub.subscribe(events).pipe(Effect.map(Stream.fromSubscription))

      const runtime = yield* request({
        method: "Runtime.evaluate",
        params: { expression: "globalThis.Bun !== undefined", returnByValue: true },
        result: RuntimeIsBun,
        timeout: handshakeTimeout,
      }).pipe(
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
