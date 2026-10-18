import { BunRuntime } from "@effect/platform-bun"
import { Effect } from "effect"
import { Command } from "effect/cli"

import packageJson from "#package.json" with { type: "json" }
import { layer, readme } from "./cli.ts"

readme.pipe(Command.run({ version: packageJson.version }), Effect.provide(layer), BunRuntime.runMain)
