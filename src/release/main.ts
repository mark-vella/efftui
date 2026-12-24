import { Effect } from "effect"
import { Command } from "effect/cli"

import { BunRuntime } from "@effect/platform-bun"

import packageJson from "#package.json" with { type: "json" }

import { layer, release } from "./cli.ts"

release.pipe(Command.run({ version: packageJson.version }), Effect.provide(layer), BunRuntime.runMain)
