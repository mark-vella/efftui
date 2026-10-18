import { Effect } from "effect"
import { Socket } from "effect/socket"

export const sendRawSpans = Effect.fnUntraced(function* (port: number, name: string, lines: ReadonlyArray<string>) {
  const socket = yield* Socket.makeWebSocket(`ws://localhost:${port}/?name=${name}`)

  yield* socket.reader

  const writer = yield* socket.writer

  yield* Effect.forEach(lines, (line) => writer.write(`${line}\n`), { discard: true })
}, Effect.provide(Socket.layerWebSocketConstructorGlobal))
