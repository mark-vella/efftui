import { expect } from "bun:test"
import * as Array from "effect/Array"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Ref from "effect/Ref"
import * as String from "effect/String"
import * as Socket from "effect/socket/Socket"

import { it } from "@efftui/testing/effect-test.ts"

import { layerWebSocketConstructor } from "./bun-websocket-client.ts"
import * as BunWebSocketServer from "./bun-websocket-server.ts"

const frame = Function.pipe("x", String.repeat(1024))
const frames = 1024

it.live("a client that writes 1 MiB without pausing delivers every frame", () =>
  Effect.gen(function* () {
    const server = yield* BunWebSocketServer.make(0)
    const received = yield* Ref.make(0)
    const delivered = yield* Deferred.make<void>()

    yield* server
      .run((socket) =>
        Socket.readerString(socket).pipe(
          Effect.flatMap((pull) =>
            pull.pipe(
              Effect.flatMap((batch) => Ref.updateAndGet(received, (count) => count + batch.length)),
              Effect.flatMap((count) => (count === frames ? Deferred.succeed(delivered, undefined) : Effect.void)),
              Effect.forever,
            ),
          ),
          Effect.scoped,
          Effect.ignore,
        ),
      )
      .pipe(Effect.forkScoped)

    const client = yield* Socket.makeWebSocket(`ws://127.0.0.1:${server.address.port}`)
    yield* client.reader
    const writer = yield* client.writer

    yield* Effect.forEach(Array.replicate(frame, frames), (data) => writer.write(data), {
      concurrency: 1,
      discard: true,
    })
    yield* Deferred.await(delivered)

    const receivedFrames = yield* Ref.get(received)
    expect(receivedFrames).toBe(frames)
  }).pipe(Effect.provide(layerWebSocketConstructor)),
)
