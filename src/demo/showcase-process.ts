import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import * as Stream from "effect/Stream"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { BunChildProcessSpawner, BunFileSystem, BunPath } from "@effect/platform-bun"
import type { AppLayer } from "@efftui/app/runtime.ts"
import * as DevToolsClients from "@efftui/devtools/clients.ts"
import { ServerStatus } from "@efftui/devtools/domain.ts"

const showcaseWhileListening = Layer.effectDiscard(
  Effect.gen(function* () {
    const clients = yield* DevToolsClients.DevToolsClients
    const host = yield* DevToolsClients.ServerHost
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const path = yield* Path.Path
    const script = yield* path.fromFileUrl(new URL("showcase.ts", import.meta.url)).pipe(Effect.orDie)

    const runShowcase = Effect.fn("Showcase.run")(
      function* (port: number) {
        const handle = yield* spawner.spawn(
          ChildProcess.make("bun", [script], {
            env: { DEVTOOLS_URL: `ws://${host}:${port}/?name=showcase` },
            extendEnv: true,
            stdin: "ignore",
            stdout: "ignore",
            stderr: "ignore",
            forceKillAfter: "5 seconds",
          }),
        )

        const exitCode = yield* handle.exitCode

        yield* Effect.logWarning(
          "Showcase process exited. Demo traffic has stopped; stop and start the server to run it again.",
        ).pipe(Effect.annotateLogs({ exitCode }))
      },
      Effect.scoped,
      Effect.catch((error) =>
        Effect.logError("Could not start or monitor the showcase process. Check the reported process error.", error),
      ),
    )

    yield* clients.status.pipe(
      Stream.switchMap(
        ServerStatus.$match({
          Listening: (listening) => Stream.fromEffect(runShowcase(listening.port)),
          Stopped: () => Stream.empty,
          Starting: () => Stream.empty,
          Failed: () => Stream.empty,
        }),
      ),
      Stream.runDrain,
      Effect.forkScoped,
    )
  }),
).pipe(Layer.provide(BunChildProcessSpawner.layer.pipe(Layer.provideMerge([BunFileSystem.layer, BunPath.layer]))))

/**
 * `app` with its DevTools server started at launch, and the showcase app (`showcase.ts`) run as a child process
 * connected to that server whenever it listens, named `showcase`. The child is stopped when the server stops or the
 * layer's scope closes, and a fresh one starts each time the server listens again. Its output is discarded, and a
 * failure to start it or its exit is logged.
 */
export const withShowcase = (app: AppLayer): AppLayer =>
  Layer.mergeAll(showcaseWhileListening, DevToolsClients.serverStartedAtLaunch).pipe(Layer.provideMerge(app))
