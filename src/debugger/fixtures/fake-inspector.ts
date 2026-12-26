import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { InspectorUrl } from "@efftui/debugger/InspectorClient.ts"
import { jsonLiteral } from "@efftui/debugger/json-literal.ts"

export type InspectorRequest = typeof InspectorRequest.Type

const InspectorRequest = Schema.fromJsonString(Schema.Struct({ id: Schema.Int, method: Schema.String }))

const decodeRequest = Schema.decodeUnknownOption(InspectorRequest)

export const serveFakeInspector = (reply: (request: InspectorRequest) => ReadonlyArray<Schema.JsonObject>) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: (request, server) =>
          server.upgrade(request) ? undefined : new Response("expected a WebSocket upgrade", { status: 426 }),
        websocket: {
          message: (socket, message) =>
            Option.match(decodeRequest(String(message)), {
              onNone: () => {},
              onSome: (request) =>
                Array.forEach(reply(request), (frame) => {
                  socket.send(jsonLiteral(frame))
                }),
            }),
        },
      }),
    ),
    (server) => Effect.promise(() => server.stop(true)),
  ).pipe(
    Effect.flatMap((server) =>
      Function.pipe(`ws://127.0.0.1:${String(server.port)}/fake`, Schema.decodeEffect(InspectorUrl)),
    ),
    Effect.orDie,
  )
