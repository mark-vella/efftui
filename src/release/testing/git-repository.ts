import * as Array from "effect/Array"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Path from "effect/Path"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

export type GitRepository = {
  readonly directory: string
  readonly origin: string
  readonly git: (args: ReadonlyArray<string>) => Effect.Effect<void>
}

/**
 * A scoped temporary repository on `main` with no commits, whose `origin` remote is an empty bare repository beside
 * it. Git runs without the user's or the system's configuration. `git` runs a git command in the work tree.
 */
export const gitRepository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "efftui-git-" })
  const searchPath = yield* Config.String("PATH")
  const env = { PATH: searchPath, HOME: root, XDG_CONFIG_HOME: root, GIT_CONFIG_NOSYSTEM: "1" }
  const directory = path.join(root, "work")
  const origin = path.join(root, "origin.git")

  const git = (cwd: string, args: ReadonlyArray<string>) =>
    spawner
      .exitCode(
        ChildProcess.make("git", args, {
          cwd,
          env,
          extendEnv: false,
          stdout: "ignore",
          stderr: "inherit",
          forceKillAfter: "5 seconds",
        }),
      )
      .pipe(
        Effect.filterOrFail(
          (exitCode) => exitCode === ChildProcessSpawner.ExitCode(0),
          (exitCode) => new Error(`git ${Array.join(args, " ")} exited with ${exitCode}`),
        ),
        Effect.orDie,
      )

  yield* git(root, ["init", "--quiet", "--initial-branch=main", directory])
  yield* git(root, ["init", "--quiet", "--bare", "--initial-branch=main", origin])
  yield* git(directory, ["remote", "add", "origin", origin])

  return { directory, origin, git: (args) => git(directory, args) } satisfies GitRepository
})
