import { Effect } from "effect"
import { DevTools } from "effect/devtools"

import { BunRuntime } from "@effect/platform-bun"

import { demo } from "./program.ts"

demo.pipe(Effect.provide(DevTools.layer("ws://localhost:34437/?name=demo-app")), BunRuntime.runMain)
