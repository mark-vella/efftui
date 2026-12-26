import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Function from "effect/Function"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"

import { testEffect } from "@efftui/testing/effect-test.ts"

import * as InspectorClient from "./InspectorClient.ts"
import { serveFakeInspector } from "./fixtures/fake-inspector.ts"
import type { InspectorRequest } from "./fixtures/fake-inspector.ts"
import * as Inspectable from "./fixtures/inspectable-process.ts"

const it = testEffect(InspectorClient.inspectorClientLayer)

const decodeUrl = Schema.decodeUnknownResult(InspectorClient.InspectorUrl)

const Anything = Schema.Json

test("accepts ws and wss inspector URLs and rejects other schemes", () => {
  expect(Result.isSuccess(decodeUrl("ws://127.0.0.1:9229/4b7e"))).toBe(true)
  expect(Result.isSuccess(decodeUrl("wss://debug.example.com/session"))).toBe(true)
  expect(Result.isFailure(decodeUrl("http://127.0.0.1:9229"))).toBe(true)
  expect(Result.isFailure(decodeUrl("127.0.0.1:9229"))).toBe(true)
})

it.live(
  "fails with InspectorConnectFailed when nothing listens at the URL",
  () =>
    Effect.gen(function* () {
      const url = yield* Function.pipe("ws://127.0.0.1:1/nobody", Schema.decodeEffect(InspectorClient.InspectorUrl))
      const inspector = yield* InspectorClient.InspectorClient

      const error = yield* inspector.connect(url).pipe(Effect.flip)

      expect(error.reason).toBeInstanceOf(InspectorClient.InspectorConnectFailed)
      expect(error.reason).toMatchObject({ url: "ws://127.0.0.1:1/nobody" })
    }),
  Inspectable.debuggeeTestTimeout,
)

const answerAsNode = (request: InspectorRequest): ReadonlyArray<Schema.JsonObject> => [
  request.method === "Runtime.evaluate"
    ? { id: request.id, result: { result: { type: "boolean", value: false } } }
    : { id: request.id },
]

it.live(
  "fails the connection with InspectorUnresponsive when the inspector never answers its first request",
  () =>
    Effect.gen(function* () {
      const url = yield* serveFakeInspector(() => [])
      const inspector = yield* InspectorClient.InspectorClient

      const error = yield* inspector.connect(url, { handshakeTimeout: Duration.millis(200) }).pipe(Effect.flip)

      expect(error.reason).toEqual(
        InspectorClient.InspectorUnresponsive.make({ url: url.href, timeout: Duration.millis(200) }),
      )
    }),
  Inspectable.debuggeeTestTimeout,
)

it.live(
  "fails a later request the inspector never answers with InspectorTimedOut",
  () =>
    Effect.gen(function* () {
      const url = yield* serveFakeInspector((request) =>
        request.method === "Runtime.evaluate" ? answerAsNode(request) : [],
      )

      const inspector = yield* InspectorClient.InspectorClient
      const connection = yield* inspector.connect(url, { requestTimeout: Duration.millis(200) })

      const error = yield* connection.send("Debugger.enable", {}, Schema.Struct({})).pipe(Effect.flip)

      expect(error.reason).toEqual(
        InspectorClient.InspectorTimedOut.make({ method: "Debugger.enable", timeout: Duration.millis(200) }),
      )
    }),
  Inspectable.debuggeeTestTimeout,
)

it.live(
  "settles a command whose reply carries no result",
  () =>
    Effect.gen(function* () {
      const url = yield* serveFakeInspector(answerAsNode)
      const inspector = yield* InspectorClient.InspectorClient
      const connection = yield* inspector.connect(url, { requestTimeout: Duration.millis(200) })

      const acknowledged = yield* connection.send("Debugger.enable", {}, Schema.Struct({}))

      expect(connection.dialect).toBe("Cdp")
      expect(acknowledged).toEqual({})
    }),
  Inspectable.debuggeeTestTimeout,
)

it.live(
  "two connections to one inspector start numbering their requests at different ids",
  () =>
    Effect.gen(function* () {
      const firstIds: Array<number> = []

      const url = yield* serveFakeInspector((request) => {
        if (request.method === "Runtime.evaluate") {
          firstIds.push(request.id)
        }

        return answerAsNode(request)
      })

      const inspector = yield* InspectorClient.InspectorClient
      yield* inspector.connect(url)
      yield* inspector.connect(url)

      expect(firstIds).toHaveLength(2)
      expect(firstIds[0]).not.toBe(firstIds[1])
    }),
  Inspectable.debuggeeTestTimeout,
)

it.live(
  "fails a command whose rejection omits the error code with InspectorCommandFailed",
  () =>
    Effect.gen(function* () {
      const url = yield* serveFakeInspector((request) =>
        request.method === "Debugger.resume"
          ? [{ id: request.id, error: { message: "Debugger agent is not enabled" } }]
          : answerAsNode(request),
      )

      const inspector = yield* InspectorClient.InspectorClient
      const connection = yield* inspector.connect(url)

      const error = yield* connection.send("Debugger.resume", {}, Schema.Struct({})).pipe(Effect.flip)

      expect(error.reason).toEqual(
        InspectorClient.InspectorCommandFailed.make({
          method: "Debugger.resume",
          code: Option.none(),
          detail: Option.some("Debugger agent is not enabled"),
        }),
      )
    }),
  Inspectable.debuggeeTestTimeout,
)

it.live(
  "logs and drops a malformed paused event instead of publishing it",
  () =>
    Effect.gen(function* () {
      const warnings: Array<string> = []

      const collectWarnings = Logger.layer([
        Logger.make((log) => {
          if (log.logLevel === "Warn") {
            warnings.push(String(Array.ensure(log.message)[0]))
          }
        }),
      ])

      const url = yield* serveFakeInspector((request) =>
        request.method === "Debugger.enable"
          ? [
              {
                method: "Debugger.paused",
                params: { reason: "other", callFrames: [{ location: { scriptId: "1", lineNumber: 0 } }] },
              },
              { method: "Debugger.resumed" },
              { id: request.id },
            ]
          : answerAsNode(request),
      )

      const inspector = yield* InspectorClient.InspectorClient
      const connection = yield* inspector.connect(url).pipe(Effect.provide(collectWarnings))
      const events = yield* connection.subscribe

      yield* connection.send("Debugger.enable", {}, Schema.Struct({}))
      const maybeFirst = yield* Stream.runHead(events)

      expect(maybeFirst).toEqual(Option.some(expect.objectContaining({ method: "Debugger.resumed" })))
      expect(warnings).toEqual(["InspectorClient dropped an unreadable frame"])
    }),
  Inspectable.debuggeeTestTimeout,
)

it.live(
  "fails with InspectorResponseInvalid when a result does not match the expected shape",
  () =>
    Effect.gen(function* () {
      const url = yield* serveFakeInspector((request) => [
        { id: request.id, result: { result: { type: "undefined" } } },
      ])

      const inspector = yield* InspectorClient.InspectorClient
      const error = yield* inspector.connect(url).pipe(Effect.flip)

      expect(error.reason).toBeInstanceOf(InspectorClient.InspectorResponseInvalid)
      expect(error.reason).toMatchObject({ method: "Runtime.evaluate" })
    }),
  Inspectable.debuggeeTestTimeout,
)

describe.each<[Inspectable.InspectorRuntime, string]>([
  ["node", "'Nope.missing' wasn't found"],
  ["bun", "'Nope' domain was not found"],
])("InspectorClient connected to a %s inspector", (runtime, missingMethodMessage) => {
  it.live(
    "surfaces a rejected command with the inspector's error code and message",
    () =>
      Effect.gen(function* () {
        const { url } = yield* Inspectable.spawnInspectable(runtime, "pausing-program.ts")
        const inspector = yield* InspectorClient.InspectorClient
        const connection = yield* inspector.connect(url)

        const error = yield* connection.send("Nope.missing", {}, Anything).pipe(Effect.flip)

        expect(error.reason).toEqual(
          InspectorClient.InspectorCommandFailed.make({
            method: "Nope.missing",
            code: Option.some(-32_601),
            detail: Option.some(missingMethodMessage),
          }),
        )
      }),
    Inspectable.debuggeeTestTimeout,
  )

  it.live(
    "fails a request made after its connection closed with InspectorDisconnected, well within the request timeout",
    () =>
      Effect.gen(function* () {
        const { url } = yield* Inspectable.spawnInspectable(runtime, "pausing-program.ts")
        const inspector = yield* InspectorClient.InspectorClient
        const scope = yield* Scope.make()

        const connection = yield* inspector
          .connect(url, { requestTimeout: Duration.seconds(2) })
          .pipe(Scope.provide(scope))

        yield* Scope.close(scope, Exit.void)

        const error = yield* connection
          .send("Runtime.evaluate", { expression: "1", returnByValue: true }, Anything)
          .pipe(Effect.timeout(Duration.seconds(1)), Effect.flip)

        expect(error).toEqual(
          InspectorClient.InspectorError.make({
            reason: InspectorClient.InspectorDisconnected.make({ method: "Runtime.evaluate", cause: Option.none() }),
          }),
        )
      }),
    Inspectable.debuggeeTestTimeout,
  )

  it.live(
    "fails commands with InspectorDisconnected once the debuggee exits",
    () =>
      Effect.gen(function* () {
        const debuggee = yield* Inspectable.spawnInspectable(runtime, "pausing-program.ts")
        const inspector = yield* InspectorClient.InspectorClient
        const connection = yield* inspector.connect(debuggee.url)

        yield* debuggee.terminate

        const error = yield* connection
          .send("Runtime.evaluate", { expression: "1", returnByValue: true }, Anything)
          .pipe(Effect.flip)

        expect(error.reason).toBeInstanceOf(InspectorClient.InspectorDisconnected)
        expect(error.reason).toMatchObject({
          method: "Runtime.evaluate",
          cause: Option.some({ reason: { code: 1006 } }),
        })
      }),
    Inspectable.debuggeeTestTimeout,
  )
})
