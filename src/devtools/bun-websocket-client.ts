import * as Array from "effect/Array"
import * as Layer from "effect/Layer"
import * as Predicate from "effect/Predicate"
import * as Socket from "effect/socket/Socket"

type OnSent = (cause?: Error | null) => void

/**
 * Bun's global `WebSocket` has the `pause` method by which effect recognises the `ws` package, but its `send` ignores
 * the callback effect then waits on, so a write made over 64 KiB of unsent frames would never complete.
 */
class QueueingWebSocket extends globalThis.WebSocket {
  override send(data: Parameters<WebSocket["send"]>[0], onSent?: OnSent) {
    super.send(data)
    onSent?.()
  }
}

/** Provides Bun's `WebSocket` client. A write completes once its frames are queued. */
export const layerWebSocketConstructor = Layer.succeed(Socket.WebSocketConstructor, (url, options) => {
  if (options === undefined || Predicate.isString(options) || Array.isArray(options)) {
    return new QueueingWebSocket(url, options)
  }

  throw new TypeError("WebSocket client options are not supported")
})
