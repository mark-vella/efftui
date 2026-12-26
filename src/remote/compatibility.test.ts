import { expect } from "bun:test"
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as Struct from "effect/Struct"
import * as Sse from "effect/encoding/Sse"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import { SessionEvent, SessionInfo } from "@efftui/server/Api.ts"
import { SessionEndpoint } from "@efftui/server/SessionEndpoint.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { sessionApi } from "@efftui/testing/session-api.ts"

import packageJson from "#package.json" with { type: "json" }

import * as RemoteSession from "./RemoteSession.ts"

const it = testEffect(Layer.mergeAll(BunServices.layer, BunCrypto.layer))

const version = "0.0.0-undecodable"

const incompatibleWire = Effect.fnUntraced(function* (fault: "snapshot" | "event") {
  const subscriptions = yield* Ref.make(0)
  const codec = Schema.toCodecJson(SessionEvent)
  const encode = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

  const http = Layer.effect(
    HttpClient.HttpClient,
    HttpClient.HttpClient.useSync((client) =>
      HttpClient.transform(client, (effect, request) =>
        effect.pipe(
          Effect.flatMap((response) => {
            if (request.url.endsWith("/api/info")) {
              return Effect.gen(function* () {
                const info = yield* response.text.pipe(
                  Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(SessionInfo)))),
                )

                const body = yield* encode({ ...info, version })

                return HttpClientResponse.fromWeb(request, new Response(body, { headers: response.headers }))
              }).pipe(Effect.orDie)
            }

            if (!request.url.endsWith("/api/events")) {
              return Effect.succeed(response)
            }

            const bytes = response.stream.pipe(
              Stream.decodeText,
              Stream.pipeThroughChannel(Sse.decodeDataSchema(codec)),
              Stream.mapEffect((message) =>
                Function.pipe(
                  message.data,
                  Schema.encodeEffect(SessionEvent),
                  Effect.flatMap((event) => {
                    if (fault === "snapshot" && event.type === "session.snapshot") {
                      return encode(Struct.omit(event, ["revisions"]))
                    }

                    if (fault === "event" && event.type === "polling.updated") {
                      return encode(Struct.omit(event, ["revision"]))
                    }

                    return encode(event)
                  }),
                  Effect.map((encoded) => Sse.Event.make({ event: "message", id: undefined, data: encoded })),
                ),
              ),
              Stream.pipeThroughChannel(Sse.encode()),
              Stream.encodeText,
            )

            return Ref.update(subscriptions, (count) => count + 1).pipe(
              Effect.as(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(Stream.toReadableStream(bytes), { headers: response.headers }),
                ),
              ),
            )
          }),
        ),
      ),
    ),
  ).pipe(Layer.provide(FetchHttpClient.layer))

  return { http, subscriptions }
})

it.live("an undecodable snapshot fails promptly with versions, endpoint and an explicit restart remedy", () =>
  Effect.gen(function* () {
    const stateHome = yield* Config.String("XDG_STATE_HOME")

    const session = yield* Layer.build(sessionApi({ server: { port: 0 } }, { XDG_STATE_HOME: stateHome }))

    const endpoint = Context.get(session, SessionEndpoint)
    yield* Context.get(session, SessionWrites).startServer(tuiConsumer)
    const wire = yield* incompatibleWire("snapshot")

    const timings = {
      ...RemoteSession.RemoteTimings.defaultValue(),
      connect: Duration.millis(200),
      request: Duration.millis(500),
    }

    const error = yield* RemoteSession.remoteSessionLayer({ endpoint }).pipe(
      Layer.provide(wire.http),
      Layer.provide(Layer.succeed(RemoteSession.RemoteTimings, timings)),
      Layer.build,
      Effect.flip,
      Effect.timeout("500 millis"),
    )

    const subscriptions = yield* Ref.get(wire.subscriptions)
    expect(error).toHaveProperty("_tag", "Remote.SessionIncompatible")
    expect(error).toMatchObject({
      sessionVersion: version,
      clientVersion: packageJson.version,
      apiUrl: endpoint.apiUrl,
    })
    expect(error.message).toContain("efftui session restart")
    expect(subscriptions).toBe(1)
  }),
)

it.live("an undecodable event after attachment ends the remote lifetime without retrying or changing the session", () =>
  Effect.gen(function* () {
    const stateHome = yield* Config.String("XDG_STATE_HOME")

    const session = yield* Layer.build(sessionApi({ server: { port: 0 } }, { XDG_STATE_HOME: stateHome }))

    const endpoint = Context.get(session, SessionEndpoint)
    const writes = Context.get(session, SessionWrites)

    yield* writes.startServer(tuiConsumer)

    const wire = yield* incompatibleWire("event")
    const context = yield* RemoteSession.remoteSessionLayer({ endpoint }).pipe(Layer.provide(wire.http), Layer.build)
    const remote = Context.get(context, RemoteSession.RemoteSession)

    yield* writes.setPolling(tuiConsumer, { interval: Option.some(Duration.millis(750)), paused: Option.none() })

    const error = yield* remote.incompatible.pipe(Effect.flip, Effect.timeout("500 millis"))

    const subscriptions = yield* Ref.get(wire.subscriptions)
    expect(error).toHaveProperty("_tag", "Remote.SessionIncompatible")
    expect(error).toMatchObject({
      sessionVersion: version,
      clientVersion: packageJson.version,
      apiUrl: endpoint.apiUrl,
    })
    expect(subscriptions).toBe(1)
    const { last: maybeLast } = yield* writes.current
    expect(maybeLast).toMatchObject({ value: { write: "SetPolling" } })
  }),
)
