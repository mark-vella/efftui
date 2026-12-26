import * as Console from "effect/Console"
import * as Effect from "effect/Effect"

import { BunRuntime } from "@effect/platform-bun"
import * as Git from "@efftui/release/git/Git.ts"

const program = Effect.gen(function* () {
  const git = yield* Git.Git
  const committed = yield* git.commitFile({ file: "package.json", message: "chore(release): v9.9.9" })

  yield* git.createTag({ tag: Git.TagName.make("v9.9.9"), message: "v9.9.9" })
  yield* git.push({ branch: Git.BranchName.make("main"), tag: Git.TagName.make("v9.9.9") })
  yield* Console.log(committed)
})

BunRuntime.runMain(program.pipe(Effect.provide(Git.gitLayer(process.cwd()))))
