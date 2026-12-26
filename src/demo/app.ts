import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as DevTools from "effect/devtools/DevTools"

import { BunRuntime } from "@effect/platform-bun"
import { layerWebSocketConstructor } from "@efftui/devtools/bun-websocket-client.ts"

import { demo } from "./program.ts"

const devTools = DevTools.layerWebSocket("ws://localhost:34437/?name=demo-app").pipe(
  Layer.provide(layerWebSocketConstructor),
)

demo.pipe(Effect.provide(devTools), BunRuntime.runMain)
