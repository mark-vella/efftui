import { describe, expect } from "bun:test"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as ChildProcess from "effect/process/ChildProcess"
import * as TestConsole from "effect/testing/TestConsole"

import { CommitSha, Git, TagName, gitIsolatedLayer } from "@efftui/release/git/Git.ts"
import { CommandFailed } from "@efftui/release/git/error.ts"
import { GitHub } from "@efftui/release/github/GitHub.ts"
import { gitRepository } from "@efftui/release/testing/git-repository.ts"
import { releaseServices } from "@efftui/release/testing/release-services.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { Release, releaseLayer } from "./Release.ts"
import { DirtyWorktree, NotOnMain, TagExists, TagNotCreated, VersionUnchanged } from "./error.ts"
import { Version } from "./model.ts"
import { run } from "./process.ts"

const it = testEffect(releaseServices)

const manifest = (at: string) => `{
  "name": "@markvella/efftui",
  "version": "${at}",
  "description": "A terminal UI for Effect Dev Tools",
  "private": true,
  "license": "MIT",
  "repository": {
    "type": "git",
    "url": "git+https://github.com/mark-vella/efftui.git"
  },
  "homepage": "https://github.com/mark-vella/efftui#readme",
  "bugs": {
    "url": "https://github.com/mark-vella/efftui/issues"
  },
  "dependencies": {
    "effect": "catalog:runtime"
  }
}
`

const tag = TagName.make("v9.9.9")

const gitIn = Effect.fnUntraced(function* (directory: string, args: ReadonlyArray<string>) {
  const env = {
    PATH: yield* Config.String("PATH"),
    HOME: directory,
    XDG_CONFIG_HOME: directory,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "efftui-test",
    GIT_AUTHOR_EMAIL: "test@efftui.invalid",
    GIT_COMMITTER_NAME: "efftui-test",
    GIT_COMMITTER_EMAIL: "test@efftui.invalid",
  }

  const stdout = yield* run(
    ChildProcess.make("git", args, { cwd: directory, env, extendEnv: false, forceKillAfter: "5 seconds" }),
    "git",
  )

  return stdout.trim()
})

const releaseRepository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const repository = yield* gitRepository

  yield* fs.writeFileString(path.join(repository.directory, "package.json"), manifest("1.0.0"))

  yield* Effect.gen(function* () {
    const git = yield* Git

    yield* git.commitFile({ file: "package.json", message: "initial" })
  }).pipe(Effect.provide(gitIsolatedLayer(repository.directory)))

  return repository
})

const refs = (directory: string) =>
  Effect.gen(function* () {
    const git = yield* Git

    return { head: yield* git.headCommit, tag: yield* git.tagCommit(tag) }
  }).pipe(Effect.provide(gitIsolatedLayer(directory)))

const versionIn = (directory: string, input: { readonly version: string; readonly push: boolean }) =>
  Release.use((release) => release.version({ version: Version.make(input.version), push: input.push })).pipe(
    Effect.provide(releaseLayer(directory).pipe(Layer.provide([gitIsolatedLayer(directory), Layer.mock(GitHub)({})]))),
  )

describe("release version", () => {
  it.live(
    "bumps, commits and tags locally, and pushes the branch and the tag only when asked",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const repository = yield* releaseRepository

        yield* versionIn(repository.directory, { version: "9.9.9", push: false })

        const local = yield* refs(repository.directory)
        const bumped = yield* fs.readFileString(path.join(repository.directory, "package.json"))
        const subject = yield* gitIn(repository.directory, ["log", "-1", "--format=%s"])
        const printed = yield* TestConsole.logLines

        const maybeOriginTag = yield* Effect.gen(function* () {
          const git = yield* Git

          return yield* git.tagCommit(tag)
        }).pipe(Effect.provide(gitIsolatedLayer(repository.origin)))

        expect(bumped).toBe(manifest("9.9.9"))
        expect(subject).toBe("chore(release): v9.9.9")
        expect(local.tag).toEqual(Option.some(local.head))
        expect(maybeOriginTag).toEqual(Option.none())
        expect(printed).toEqual([
          "Committed chore(release): v9.9.9 and tagged v9.9.9.",
          "Push to publish: git push --atomic --no-follow-tags origin refs/heads/main:refs/heads/main refs/tags/v9.9.9:refs/tags/v9.9.9",
        ])

        yield* versionIn(repository.directory, { version: "9.9.9", push: true })

        const pushedLocal = yield* refs(repository.directory)
        const pushedOrigin = yield* refs(repository.origin)
        const commits = yield* gitIn(repository.directory, ["rev-list", "--count", "HEAD"])

        expect(pushedLocal).toEqual(local)
        expect(pushedOrigin).toEqual(local)
        expect(commits).toBe("2")
      }),
    30_000,
  )

  it.live(
    "refuses a dirty worktree, a branch other than main, a tag elsewhere and an untagged unchanged version",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const repository = yield* releaseRepository
        const notes = path.join(repository.directory, "notes.txt")

        yield* fs.writeFileString(notes, "draft\n")

        const dirtyError = yield* versionIn(repository.directory, { version: "9.9.9", push: false }).pipe(Effect.flip)

        expect(dirtyError).toEqual(DirtyWorktree.make({}))

        yield* fs.remove(notes)
        yield* gitIn(repository.directory, ["switch", "--quiet", "-c", "x"])

        const branchError = yield* versionIn(repository.directory, { version: "9.9.9", push: false }).pipe(Effect.flip)

        expect(branchError).toEqual(NotOnMain.make({ branch: "x" }))

        yield* gitIn(repository.directory, ["switch", "--quiet", "main"])
        yield* gitIn(repository.directory, ["tag", "v9.9.9"])
        yield* fs.writeFileString(notes, "more\n")
        yield* gitIn(repository.directory, ["add", "notes.txt"])
        yield* gitIn(repository.directory, ["commit", "--quiet", "-m", "notes"])

        const tagError = yield* versionIn(repository.directory, { version: "9.9.9", push: false }).pipe(Effect.flip)

        const unchangedError = yield* versionIn(repository.directory, { version: "1.0.0", push: false }).pipe(
          Effect.flip,
        )

        const packageJson = yield* fs.readFileString(path.join(repository.directory, "package.json"))

        expect(tagError).toEqual(TagExists.make({ tag: "v9.9.9" }))
        expect(unchangedError).toEqual(VersionUnchanged.make({ version: "1.0.0" }))
        expect(packageJson).toBe(manifest("1.0.0"))
      }),
    30_000,
  )

  it.live(
    "a rejected commit leaves package.json, the index and the history as they were",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const repository = yield* releaseRepository
        const hook = path.join(repository.directory, ".git", "hooks", "pre-commit")

        yield* fs.makeDirectory(path.dirname(hook), { recursive: true })
        yield* fs.writeFileString(hook, "#!/bin/sh\nexit 1\n")
        yield* fs.chmod(hook, 0o755)

        const error = yield* versionIn(repository.directory, { version: "9.9.9", push: false }).pipe(Effect.flip)

        const packageJson = yield* fs.readFileString(path.join(repository.directory, "package.json"))
        const status = yield* gitIn(repository.directory, ["status", "--porcelain"])
        const commits = yield* gitIn(repository.directory, ["rev-list", "--count", "HEAD"])
        const tags = yield* gitIn(repository.directory, ["tag", "--list"])

        expect(error).toBeInstanceOf(CommandFailed)
        expect(error).toMatchObject({ operation: "commitFile" })
        expect(packageJson).toBe(manifest("1.0.0"))
        expect(status).toBe("")
        expect(commits).toBe("1")
        expect(tags).toBe("")

        yield* fs.remove(hook)
        yield* versionIn(repository.directory, { version: "9.9.9", push: false })

        const bumped = yield* fs.readFileString(path.join(repository.directory, "package.json"))
        const subject = yield* gitIn(repository.directory, ["log", "-1", "--format=%s"])

        expect(bumped).toBe(manifest("9.9.9"))
        expect(subject).toBe("chore(release): v9.9.9")
      }),
    30_000,
  )

  it.live(
    "when undoing a rejected commit also fails, the commit failure still surfaces and the undo failure is reported",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const repository = yield* releaseRepository
        const hook = path.join(repository.directory, ".git", "hooks", "pre-commit")

        yield* fs.makeDirectory(path.dirname(hook), { recursive: true })
        yield* fs.writeFileString(hook, "#!/bin/sh\nrm package.json\nmkdir package.json\nexit 1\n")
        yield* fs.chmod(hook, 0o755)

        const error = yield* versionIn(repository.directory, { version: "9.9.9", push: false }).pipe(Effect.flip)

        const errors = yield* TestConsole.errorLines
        const commits = yield* gitIn(repository.directory, ["rev-list", "--count", "HEAD"])

        expect(error).toBeInstanceOf(CommandFailed)
        expect(error).toMatchObject({ operation: "commitFile" })
        expect(errors).toEqual([
          `The commit failed and the package.json bump could not be undone (BadResource: FileSystem.writeFile (${path.join(repository.directory, "package.json")})); check git status before running release version again.`,
        ])
        expect(commits).toBe("1")
      }),
    30_000,
  )

  it.live(
    "when tagging fails after the commit, says so, and a rerun tags that commit instead of committing again",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const repository = yield* releaseRepository
        const lock = path.join(repository.directory, ".git", "refs", "tags", "v9.9.9.lock")

        yield* fs.makeDirectory(path.dirname(lock), { recursive: true })
        yield* fs.writeFileString(lock, "")

        const error = yield* versionIn(repository.directory, { version: "9.9.9", push: false }).pipe(Effect.flip)
        const head = yield* gitIn(repository.directory, ["rev-parse", "HEAD"])
        const releaseCommit = CommitSha.make(head)

        const status = yield* gitIn(repository.directory, ["status", "--porcelain"])
        const subject = yield* gitIn(repository.directory, ["log", "-1", "--format=%s"])
        const tags = yield* gitIn(repository.directory, ["tag", "--list"])

        expect(error).toBeInstanceOf(TagNotCreated)
        expect(error).toMatchObject({ tag: "v9.9.9", commit: releaseCommit })
        expect(status).toBe("")
        expect(subject).toBe("chore(release): v9.9.9")
        expect(tags).toBe("")

        yield* fs.remove(lock)
        yield* versionIn(repository.directory, { version: "9.9.9", push: false })

        const local = yield* refs(repository.directory)

        const printed = yield* TestConsole.logLines
        const commits = yield* gitIn(repository.directory, ["rev-list", "--count", "HEAD"])
        const packageJson = yield* fs.readFileString(path.join(repository.directory, "package.json"))

        expect(printed).toEqual([
          `Tagged the existing release commit ${releaseCommit} as v9.9.9.`,
          "Push to publish: git push --atomic --no-follow-tags origin refs/heads/main:refs/heads/main refs/tags/v9.9.9:refs/tags/v9.9.9",
        ])
        expect(local.tag).toEqual(Option.some(local.head))
        expect(local.head).toBe(releaseCommit)
        expect(commits).toBe("2")
        expect(packageJson).toBe(manifest("9.9.9"))
      }),
    30_000,
  )
})
