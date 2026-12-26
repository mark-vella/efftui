import * as Array from "effect/Array"
import * as Config from "effect/Config"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as DevTools from "effect/devtools/DevTools"

import { BunRuntime } from "@effect/platform-bun"
import { layerWebSocketConstructor } from "@efftui/devtools/bun-websocket-client.ts"
import { maxRetainedChildren } from "@efftui/tracer/SpanTree.ts"

const childCount = 10

const leaf = Effect.fn("large.leaf")(function* (index: number) {
  yield* Effect.annotateCurrentSpan({ "leaf.index": index })
})

const child = Effect.fn("large.child")(function* (index: number) {
  yield* Effect.annotateCurrentSpan({ "child.index": index })
  yield* Effect.forEach(Array.range(1, maxRetainedChildren), leaf, { concurrency: 1, discard: true })
  yield* Effect.sleep(Duration.millis(20))
})

const largeTrace = Effect.gen(function* () {
  yield* Effect.forEach(Array.range(1, childCount), child, { concurrency: 1, discard: true })
  yield* Effect.logInfo("sent every span; the root stays open").pipe(
    Effect.annotateLogs({ spans: 1 + childCount * (1 + maxRetainedChildren) }),
  )

  return yield* Effect.never
}).pipe(Effect.withSpan("large.root"))

const devTools = Config.String("DEVTOOLS_URL").pipe(
  Config.withDefault("ws://localhost:34437/?name=large-trace"),
  Effect.map((url) => DevTools.layerWebSocket(url).pipe(Layer.provide(layerWebSocketConstructor))),
  Layer.unwrap,
)

largeTrace.pipe(Effect.provide(devTools), BunRuntime.runMain)
