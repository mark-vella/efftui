import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"

import { BunRuntime, BunServices } from "@effect/platform-bun"
import * as Git from "@efftui/release/git/Git.ts"

const program = Effect.gen(function* () {
  const git = yield* Git.Git
  const committed = yield* git.commitFile({ file: "package.json", message: "chore(release): v9.9.9" })

  yield* git.createTag({ tag: Git.TagName.make("v9.9.9"), message: "v9.9.9" })
  yield* git.push({ branch: Git.BranchName.make("main"), tag: Git.TagName.make("v9.9.9") })
  yield* Console.log(committed)
})

const workingDirectoryGit = Path.Path.pipe(
  Effect.map((path) => Git.gitLayer(path.resolve("."))),
  Layer.unwrap,
  Layer.provide(BunServices.layer),
)

BunRuntime.runMain(program.pipe(Effect.provide(workingDirectoryGit)))
