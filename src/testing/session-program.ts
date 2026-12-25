import * as Config from "effect/Config"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Stream from "effect/Stream"

import { BunCrypto, BunRuntime, BunServices } from "@effect/platform-bun"
import { jsonLiteral } from "@efftui/debugger/json-literal.ts"
import { DevToolsClients, serverStartedAtLaunch } from "@efftui/devtools/clients.ts"
import { SessionEndpoint } from "@efftui/server/SessionEndpoint.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"

import { sessionApi } from "./session-api.ts"

const spansFromEveryClient = Layer.effectDiscard(
  Effect.gen(function* () {
    const clients = yield* DevToolsClients
    const store = yield* SpanStore

    yield* clients.reports.pipe(Stream.runForEach(store.ingest), Effect.forkScoped)
    yield* clients.departures.pipe(Stream.runForEach(store.ingest), Effect.forkScoped)
  }),
)

/**
 * A headless session in its own process: the session API and the collection services, with the DevTools server bound
 * to `EFFTUI_PORT` and its state under `XDG_STATE_HOME`. Prints its API URL and pid as one JSON line once it serves,
 * then runs until it is signalled.
 */
const program = Effect.gen(function* () {
  const port = yield* Config.Int("EFFTUI_PORT")
  const stateHome = yield* Config.String("XDG_STATE_HOME")

  return yield* Layer.launch(
    Layer.mergeAll(serverStartedAtLaunch, spansFromEveryClient).pipe(
      Layer.provideMerge(
        Layer.effectDiscard(
          SessionEndpoint.use((endpoint) =>
            Console.log(jsonLiteral({ apiUrl: endpoint.apiUrl, pid: endpoint.pid, port })),
          ),
        ),
      ),
      Layer.provideMerge(sessionApi({ server: { port } }, { XDG_STATE_HOME: stateHome })),
    ),
  )
})

BunRuntime.runMain(program.pipe(Effect.provide([BunServices.layer, BunCrypto.layer])))
