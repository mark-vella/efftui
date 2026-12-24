import { expect } from "bun:test"
import * as Effect from "effect/Effect"
import * as NetAddress from "effect/net/NetAddress"

import { it } from "@efftui/testing/effect-test.ts"

import * as BunWebSocketServer from "./bun-websocket-server.ts"

it.live("the WebSocket server listens on the loopback interface only", () =>
  Effect.gen(function* () {
    const server = yield* BunWebSocketServer.make(0)

    expect(NetAddress.formatHost(server.address)).toBe("127.0.0.1")
  }),
)
