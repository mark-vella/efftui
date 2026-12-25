import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"

import { BunFileSystem } from "@effect/platform-bun"
import { runCli } from "@efftui/app/cli.ts"

const [runtime = "", program = "", counter = "", ...args] = process.argv

await FileSystem.FileSystem.use((fs) => fs.writeFileString(counter, `${process.pid}\n`, { flag: "a" })).pipe(
  Effect.provide(BunFileSystem.layer),
  Effect.runPromise,
)

process.argv = [runtime, program, ...args]

runCli()
