import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Stream from "effect/Stream"
import * as DevTools from "effect/devtools/DevTools"
import * as Socket from "effect/socket/Socket"

import { layerWebSocketConstructor } from "./bun-websocket-client.ts"
import { DevToolsClients, ServerHost } from "./clients.ts"
import { ServerStatus } from "./domain.ts"

const SelfName = "efftui"

const tracerConnectingTo = (url: Deferred.Deferred<string>) =>
  DevTools.layerSocket.pipe(
    Layer.provide(url.pipe(Deferred.await, Socket.layerWebSocket)),
    Layer.provide(layerWebSocketConstructor),
  )

const announceFirstListen = (url: Deferred.Deferred<string>) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const clients = yield* DevToolsClients
      const host = yield* ServerHost

      yield* Effect.addFinalizer(() => Deferred.interrupt(url))

      yield* clients.status.pipe(
        Stream.filter(ServerStatus.$is("Listening")),
        Stream.take(1),
        Stream.runForEach((listening) => Deferred.succeed(url, `ws://${host}:${listening.port}/?name=${SelfName}`)),
        Effect.forkScoped,
      )
    }),
  )

/**
 * Builds `services` traced by an Effect DevTools client of their own server, named `efftui`, that connects when
 * the server first listens.
 */
export const watchedBySelf = <A, E, R>(services: Layer.Layer<A | DevToolsClients, E, R>) =>
  Layer.unwrap(
    Deferred.make<string>().pipe(
      Effect.map((url) =>
        announceFirstListen(url).pipe(Layer.provideMerge(services), Layer.provideMerge(tracerConnectingTo(url))),
      ),
    ),
  )
