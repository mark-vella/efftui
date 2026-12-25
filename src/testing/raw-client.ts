import * as Effect from "effect/Effect"
import * as Socket from "effect/socket/Socket"

import { layerWebSocketConstructor } from "@efftui/devtools/bun-websocket-client.ts"

export const sendRawSpans = Effect.fnUntraced(function* (port: number, name: string, lines: ReadonlyArray<string>) {
  const socket = yield* Socket.makeWebSocket(`ws://localhost:${port}/?name=${name}`)

  yield* socket.reader

  const writer = yield* socket.writer

  yield* Effect.forEach(lines, (line) => writer.write(`${line}\n`), { concurrency: 1, discard: true })
}, Effect.provide(layerWebSocketConstructor))
