import * as Effect from "effect/Effect"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"
import * as NetAddress from "effect/net/NetAddress"
import * as Socket from "effect/socket/Socket"
import * as SocketServer from "effect/socket/SocketServer"

import * as BunHttpServer from "@effect/platform-bun/BunHttpServer"

/**
 * A `SocketServer` bound to a TCP port. `address.port` is the port Bun actually bound, which differs from the
 * requested one when `make(0)` asks for an ephemeral port.
 */
export type BunWebSocketServer = SocketServer.SocketServer["Service"] & {
  readonly address: NetAddress.InetAddress
}

const openFailed = (cause: unknown) =>
  new SocketServer.SocketServerError({ reason: new SocketServer.SocketServerOpenError({ cause }) })

const close = (socket: Socket.Socket) =>
  socket.writer.pipe(
    Effect.flatMap((writer) => writer.write(new Socket.CloseEvent(1001))),
    Effect.ignore,
    Effect.scoped,
  )

export const Loopback = "127.0.0.1"

/**
 * Serves WebSocket connections on `hostname:port` (`hostname` defaults to `127.0.0.1`) through `Bun.serve` upgrades,
 * for as long as the caller's scope is open. Closing that scope interrupts every connection handler and closes its
 * socket with 1001 (going away).
 *
 * Each handler runs in the fiber of its upgraded request, so it can read the `HttpServerRequest` (URL, headers)
 * with `Effect.serviceOption`.
 *
 * Bun constraints this works around (effect 4.0.0-rc.118, Bun 1.4.2):
 * - `BunSocketServer.layerWebSocket` crashes on the first connection (`conn.pause is not a function`) because Bun
 *   substitutes its own `ws` module.
 * - `BunHttpServer` runs request fibers uninterruptibly, so a long-lived handler must opt back into interruption.
 * - Bun's graceful `server.stop()` waits for open WebSockets. The preemptive shutdown runs it before the handlers
 *   are interrupted, and a handler interrupted before it acquires the socket's reader leaves the socket open, so
 *   both are handled here.
 * - `hostname: "localhost"` binds only the first address `Bun.dns.lookup` returns (`::1` when IPv6 is listed
 *   first), which refuses `ws://127.0.0.1` clients. `127.0.0.1` accepts both `ws://localhost` and `ws://127.0.0.1`.
 */
export const make = Effect.fn("BunWebSocketServer.make")(function* (port: number, hostname: string = Loopback) {
  const http = yield* BunHttpServer.make({ port, hostname, disablePreemptiveShutdown: true }).pipe(
    Effect.mapError(openFailed),
    Effect.catchDefect((cause) => Effect.fail(openFailed(cause))),
  )

  if (!NetAddress.isInetAddress(http.address)) {
    return yield* Effect.die(`BunHttpServer bound port ${port} to a non-inet address`)
  }

  const server: BunWebSocketServer = {
    address: http.address,
    run: (handler) =>
      http
        .serve(
          HttpServerRequest.HttpServerRequest.use((request) => request.upgrade).pipe(
            Effect.flatMap((socket) => handler(socket).pipe(Effect.interruptible, Effect.ensuring(close(socket)))),
            Effect.as(HttpServerResponse.empty()),
          ),
        )
        .pipe(Effect.andThen(Effect.never), Effect.scoped),
  }

  return server
})
