import { describe, expect } from "bun:test"
import * as Cause from "effect/Cause"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Stream from "effect/Stream"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { BunServices } from "@effect/platform-bun"
import { gitRepository } from "@efftui/release/testing/git-repository.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { BranchName, Git, TagName, gitIsolatedLayer } from "./Git.ts"
import { CommandFailed } from "./error.ts"

const it = testEffect(BunServices.layer)

describe("Git", () => {
  it.live("status reports the branch and whether the worktree is clean", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const repository = yield* gitRepository

      const status = Effect.gen(function* () {
        const git = yield* Git

        return yield* git.status
      }).pipe(Effect.provide(gitIsolatedLayer(repository.directory)))

      const initial = yield* status

      expect(initial).toEqual({ branch: Option.some(BranchName.make("main")), clean: true })

      yield* fs.writeFileString(path.join(repository.directory, "notes.txt"), "draft\n")

      const drafted = yield* status

      expect(drafted).toEqual({ branch: Option.some(BranchName.make("main")), clean: false })
    }),
  )

  it.live("status reports no branch on a detached HEAD", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const repository = yield* gitRepository

      yield* fs.writeFileString(path.join(repository.directory, "package.json"), '{ "version": "9.9.9" }\n')

      yield* Effect.gen(function* () {
        const git = yield* Git

        yield* git.commitFile({ file: "package.json", message: "chore(release): v9.9.9" })
        yield* repository.git(["checkout", "--quiet", "--detach"])

        const status = yield* git.status

        expect(status).toEqual({ branch: Option.none(), clean: true })
      }).pipe(Effect.provide(gitIsolatedLayer(repository.directory)))
    }),
  )

  it.live("commitFile on a detached HEAD commits the file and returns the new HEAD", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const repository = yield* gitRepository
      const file = path.join(repository.directory, "package.json")

      yield* fs.writeFileString(file, '{ "version": "9.9.9" }\n')

      yield* Effect.gen(function* () {
        const git = yield* Git
        const start = yield* git.commitFile({ file: "package.json", message: "chore(release): v9.9.9" })

        yield* repository.git(["checkout", "--quiet", "--detach"])
        yield* fs.writeFileString(file, '{ "version": "9.9.10" }\n')

        const committed = yield* git.commitFile({ file: "package.json", message: "chore(release): v9.9.10" })

        const head = yield* git.headCommit

        expect(committed).not.toBe(start)
        expect(head).toBe(committed)
      }).pipe(Effect.provide(gitIsolatedLayer(repository.directory)))
    }),
  )

  it.live("headSubject is the subject line of the last commit", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const repository = yield* gitRepository
      const file = path.join(repository.directory, "package.json")

      yield* fs.writeFileString(file, '{ "version": "9.9.9" }\n')

      yield* Effect.gen(function* () {
        const git = yield* Git

        yield* git.commitFile({ file: "package.json", message: "chore(release): v9.9.9" })

        const firstSubject = yield* git.headSubject

        expect(firstSubject).toBe("chore(release): v9.9.9")

        yield* fs.writeFileString(file, '{ "version": "9.9.10" }\n')
        yield* git.commitFile({ file: "package.json", message: "chore(release): v9.9.10\n\nBump the version." })

        const secondSubject = yield* git.headSubject

        expect(secondSubject).toBe("chore(release): v9.9.10")
      }).pipe(Effect.provide(gitIsolatedLayer(repository.directory)))
    }),
  )

  for (const { redirects, push } of [
    {
      redirects: "remote.origin.push sends main elsewhere",
      push: [["remote.origin.push", "refs/heads/main:refs/heads/elsewhere"]],
    },
    {
      redirects: "push.default=upstream sends main to another merge branch",
      push: [
        ["push.default", "upstream"],
        ["branch.main.remote", "origin"],
        ["branch.main.merge", "refs/heads/elsewhere"],
      ],
    },
    { redirects: "remote.origin.push moves tags", push: [["remote.origin.push", "refs/tags/*:refs/tags/moved/*"]] },
  ] as const) {
    it.live(
      `every operation gives the same results when the repository config changes git's output and ${redirects}`,
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
          const repository = yield* gitRepository
          const root = path.dirname(repository.directory)
          const key = path.join(root, "signing-key")
          const allowedSigners = path.join(root, "allowed-signers")
          const file = path.join(repository.directory, "package.json")

          const keygen = yield* spawner.exitCode(
            ChildProcess.make("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "efftui-test", "-f", key], {
              stdin: "ignore",
              stdout: "ignore",
              stderr: "inherit",
              forceKillAfter: "5 seconds",
            }),
          )

          expect(keygen).toBe(ChildProcessSpawner.ExitCode(0))

          const publicKey = yield* fs.readFileString(`${key}.pub`)

          yield* fs.writeFileString(allowedSigners, `test@efftui.invalid ${publicKey}`)

          for (const config of [
            path.join(repository.directory, ".git", "config"),
            path.join(repository.origin, "config"),
          ]) {
            for (const [name, value] of [
              ["user.name", "efftui-test"],
              ["user.email", "test@efftui.invalid"],
              ["gpg.format", "ssh"],
              ["user.signingkey", key],
              ["gpg.ssh.allowedSignersFile", allowedSigners],
              ["column.ui", "always"],
              ["log.showSignature", "true"],
              ["color.ui", "always"],
              ["i18n.logOutputEncoding", "UTF-16"],
              ["push.followTags", "true"],
              ...push,
            ]) {
              yield* repository.git(["config", "--file", config, name, value])
            }
          }

          yield* fs.writeFileString(file, '{ "version": "9.9.9" }\n')
          yield* repository.git(["add", "package.json"])
          yield* repository.git(["commit", "--quiet", "-S", "-m", "chore(release): v9.9.9"])

          const origin = Effect.gen(function* () {
            const git = yield* Git

            return {
              main: yield* git.headCommit,
              v998: yield* git.tagCommit(TagName.make("v9.9.8")),
              v999: yield* git.tagCommit(TagName.make("v9.9.9")),
              v9910: yield* git.tagCommit(TagName.make("v9.9.10")),
            }
          }).pipe(Effect.provide(gitIsolatedLayer(repository.origin)))

          yield* Effect.gen(function* () {
            const git = yield* Git
            const signed = yield* git.headCommit

            const signedStatus = yield* git.status
            const signedSubject = yield* git.headSubject

            expect(signedStatus).toEqual({ branch: Option.some(BranchName.make("main")), clean: true })
            expect(signedSubject).toBe("chore(release): v9.9.9")

            yield* git.createTag({ tag: TagName.make("v9.9.8"), message: "v9.9.8" })
            yield* git.createTag({ tag: TagName.make("v9.9.9"), message: "v9.9.9" })

            const maybeSigned = yield* git.tagCommit(TagName.make("v9.9.9"))
            const maybeAbsent = yield* git.tagCommit(TagName.make("v1.0.0"))

            expect(maybeSigned).toEqual(Option.some(signed))
            expect(maybeAbsent).toEqual(Option.none())

            yield* git.push({ branch: BranchName.make("main"), tag: TagName.make("v9.9.9") })

            yield* fs.writeFileString(file, '{ "version": "9.9.10" }\n')
            yield* repository.git(["add", "package.json"])
            yield* git.unstageFile("package.json")

            const contents = yield* fs.readFileString(file)
            const unstagedStatus = yield* git.status

            expect(contents).toBe('{ "version": "9.9.10" }\n')
            expect(unstagedStatus).toEqual({ branch: Option.some(BranchName.make("main")), clean: false })

            const next = yield* git.commitFile({ file: "package.json", message: "chore(release): v9.9.10" })

            const nextHead = yield* git.headCommit
            const nextSubject = yield* git.headSubject

            expect(next).not.toBe(signed)
            expect(nextHead).toBe(next)
            expect(nextSubject).toBe("chore(release): v9.9.10")

            yield* git.createTag({ tag: TagName.make("v9.9.10"), message: "v9.9.10" })

            const maybeNext = yield* git.tagCommit(TagName.make("v9.9.10"))
            const maybeStillSigned = yield* git.tagCommit(TagName.make("v9.9.9"))
            const firstPush = yield* origin

            expect(maybeNext).toEqual(Option.some(next))
            expect(maybeStillSigned).toEqual(Option.some(signed))
            expect(firstPush).toEqual({
              main: signed,
              v998: Option.none(),
              v999: Option.some(signed),
              v9910: Option.none(),
            })

            yield* git.push({ branch: BranchName.make("main"), tag: TagName.make("v9.9.10") })

            const secondPush = yield* origin

            expect(secondPush).toEqual({
              main: next,
              v998: Option.none(),
              v999: Option.some(signed),
              v9910: Option.some(next),
            })
          }).pipe(Effect.provide(gitIsolatedLayer(repository.directory)))
        }),
    )
  }

  it.live("unstageFile takes a staged change out of the index and leaves it in the work tree", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const repository = yield* gitRepository
      const file = path.join(repository.directory, "package.json")

      yield* fs.writeFileString(file, '{ "version": "9.9.9" }\n')

      yield* Effect.gen(function* () {
        const git = yield* Git

        yield* git.commitFile({ file: "package.json", message: "chore(release): v9.9.9" })
        yield* fs.writeFileString(file, '{ "version": "9.9.10" }\n')
        yield* repository.git(["add", "package.json"])

        yield* git.unstageFile("package.json")

        const contents = yield* fs.readFileString(file)
        const editedStatus = yield* git.status

        expect(contents).toBe('{ "version": "9.9.10" }\n')
        expect(editedStatus).toEqual({ branch: Option.some(BranchName.make("main")), clean: false })

        yield* fs.writeFileString(file, '{ "version": "9.9.9" }\n')

        const restoredStatus = yield* git.status

        expect(restoredStatus).toEqual({ branch: Option.some(BranchName.make("main")), clean: true })
      }).pipe(Effect.provide(gitIsolatedLayer(repository.directory)))
    }),
  )

  it.live("an annotated tag points at the commit it was created on, and an absent tag at nothing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const repository = yield* gitRepository
      const file = path.join(repository.directory, "package.json")

      yield* fs.writeFileString(file, '{ "version": "9.9.9" }\n')

      yield* Effect.gen(function* () {
        const git = yield* Git
        const tagged = yield* git.commitFile({ file: "package.json", message: "chore(release): v9.9.9" })

        yield* git.createTag({ tag: TagName.make("v9.9.9"), message: "v9.9.9" })

        const head = yield* git.headCommit
        const maybeTagged = yield* git.tagCommit(TagName.make("v9.9.9"))
        const maybeAbsent = yield* git.tagCommit(TagName.make("v1.0.0"))
        const status = yield* git.status

        expect(head).toBe(tagged)
        expect(maybeTagged).toEqual(Option.some(tagged))
        expect(maybeAbsent).toEqual(Option.none())
        expect(status).toEqual({ branch: Option.some(BranchName.make("main")), clean: true })

        yield* fs.writeFileString(file, '{ "version": "9.9.10" }\n')

        const next = yield* git.commitFile({ file: "package.json", message: "chore(release): v9.9.10" })

        const nextHead = yield* git.headCommit
        const maybeStillTagged = yield* git.tagCommit(TagName.make("v9.9.9"))

        expect(next).not.toBe(tagged)
        expect(nextHead).toBe(next)
        expect(maybeStillTagged).toEqual(Option.some(tagged))
      }).pipe(Effect.provide(gitIsolatedLayer(repository.directory)))
    }),
  )

  it.live("commitFile on an unchanged file fails as a commitFile command failure and leaves HEAD alone", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const repository = yield* gitRepository

      yield* fs.writeFileString(path.join(repository.directory, "package.json"), '{ "version": "9.9.9" }\n')

      yield* Effect.gen(function* () {
        const git = yield* Git
        const committed = yield* git.commitFile({ file: "package.json", message: "chore(release): v9.9.9" })

        const error = yield* git
          .commitFile({ file: "package.json", message: "chore(release): v9.9.9 again" })
          .pipe(Effect.flip)

        const head = yield* git.headCommit

        expect(error).toBeInstanceOf(CommandFailed)
        expect(error.operation).toBe("commitFile")
        expect(error.pipe(Cause.fail, Cause.pretty)).toContain("nothing to commit, working tree clean")
        expect(head).toBe(committed)
      }).pipe(Effect.provide(gitIsolatedLayer(repository.directory)))
    }),
  )

  for (const { hook, says } of [
    { hook: "echo blocked by hook\nexit 1", says: "blocked by hook" },
    { hook: "exit 1", says: "git exited with code 1" },
  ]) {
    it.live(`commitFile rejected by a pre-commit hook fails with a cause that says ${says}`, () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const repository = yield* gitRepository
        const file = path.join(repository.directory, "package.json")
        const preCommit = path.join(repository.directory, ".git", "hooks", "pre-commit")

        yield* fs.writeFileString(file, '{ "version": "9.9.9" }\n')

        yield* Effect.gen(function* () {
          const git = yield* Git
          const committed = yield* git.commitFile({ file: "package.json", message: "chore(release): v9.9.9" })

          yield* fs.writeFileString(preCommit, `#!/bin/sh\n${hook}\n`)
          yield* fs.chmod(preCommit, 0o755)
          yield* fs.writeFileString(file, '{ "version": "9.9.10" }\n')

          const error = yield* git
            .commitFile({ file: "package.json", message: "chore(release): v9.9.10" })
            .pipe(Effect.flip)

          const head = yield* git.headCommit

          expect(error).toBeInstanceOf(CommandFailed)
          expect(error.operation).toBe("commitFile")
          expect(error.pipe(Cause.fail, Cause.pretty)).toContain(says)
          expect(head).toBe(committed)
        }).pipe(Effect.provide(gitIsolatedLayer(repository.directory)))
      }),
    )
  }

  it.live(
    "gitLayer commits, tags and pushes over ssh with the identity and ssh command that the environment names",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const repository = yield* gitRepository
        const root = path.dirname(repository.directory)
        const ssh = path.join(root, "ssh")

        const env = {
          PATH: yield* Config.String("PATH"),
          HOME: root,
          XDG_CONFIG_HOME: root,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_AUTHOR_NAME: "Ada Author",
          GIT_AUTHOR_EMAIL: "ada@efftui.invalid",
          GIT_COMMITTER_NAME: "Cy Committer",
          GIT_COMMITTER_EMAIL: "cy@efftui.invalid",
          GIT_SSH_COMMAND: ssh,
        }

        const git = (cwd: string, args: ReadonlyArray<string>) =>
          spawner.string(ChildProcess.make("git", args, { cwd, env, extendEnv: false, forceKillAfter: "5 seconds" }))

        yield* fs.writeFileString(ssh, '#!/bin/sh\nfor command; do :; done\nexec sh -c "$command"\n')
        yield* fs.chmod(ssh, 0o755)
        yield* repository.git(["config", "user.useConfigOnly", "true"])
        yield* repository.git(["remote", "set-url", "origin", `ssh://efftui.invalid${repository.origin}`])
        yield* fs.writeFileString(path.join(repository.directory, "package.json"), '{ "version": "9.9.9" }\n')

        const handle = yield* spawner.spawn(
          ChildProcess.make(
            process.execPath,
            [path.join(import.meta.dirname, "..", "testing", "release-version-program.ts")],
            { cwd: repository.directory, env, extendEnv: false, stdin: "ignore", forceKillAfter: "5 seconds" },
          ),
        )

        const printed = yield* Effect.all(
          {
            stdout: handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
            stderr: handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
          },
          { concurrency: "unbounded" },
        )

        const exitCode = yield* handle.exitCode

        expect({ ...printed, exitCode }).toMatchObject({
          stderr: "",
          exitCode: ChildProcessSpawner.ExitCode(0),
        })

        const committed = printed.stdout.trim()

        const identities = yield* git(repository.directory, ["log", "-1", "--format=%an <%ae>%n%cn <%ce>"])
        const pushed = yield* git(repository.origin, ["rev-parse", "main", "v9.9.9^{commit}"])

        expect(identities).toBe("Ada Author <ada@efftui.invalid>\nCy Committer <cy@efftui.invalid>\n")
        expect(pushed).toBe(`${committed}\n${committed}\n`)
      }),
  )

  it.live("push puts the branch and the tag on origin at the pushed commit, and pushing again changes nothing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const repository = yield* gitRepository
      const tag = TagName.make("v9.9.9")

      yield* fs.writeFileString(path.join(repository.directory, "package.json"), '{ "version": "9.9.9" }\n')

      const { committed, push } = yield* Effect.gen(function* () {
        const git = yield* Git
        const newCommit = yield* git.commitFile({ file: "package.json", message: "chore(release): v9.9.9" })

        yield* git.createTag({ tag, message: "v9.9.9" })

        return { committed: newCommit, push: git.push({ branch: BranchName.make("main"), tag }) }
      }).pipe(Effect.provide(gitIsolatedLayer(repository.directory)))

      const origin = Effect.gen(function* () {
        const git = yield* Git

        return { main: yield* git.headCommit, tag: yield* git.tagCommit(tag) }
      }).pipe(Effect.provide(gitIsolatedLayer(repository.origin)))

      const maybeOriginTag = yield* Effect.gen(function* () {
        const git = yield* Git

        return yield* git.tagCommit(tag)
      }).pipe(Effect.provide(gitIsolatedLayer(repository.origin)))

      expect(maybeOriginTag).toEqual(Option.none())

      yield* push

      const firstPush = yield* origin

      expect(firstPush).toEqual({ main: committed, tag: Option.some(committed) })

      yield* push

      const secondPush = yield* origin

      expect(secondPush).toEqual({ main: committed, tag: Option.some(committed) })
    }),
  )

  it.live("commitFile outside a repository fails as a commitFile command failure, even inside an enclosing one", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const repository = yield* gitRepository
      const nested = path.join(repository.directory, "nested")

      yield* fs.writeFileString(path.join(repository.directory, "package.json"), '{ "version": "9.9.9" }\n')
      yield* fs.makeDirectory(nested)
      yield* fs.writeFileString(path.join(nested, "package.json"), "{}\n")

      const enclosing = Effect.gen(function* () {
        const git = yield* Git

        return yield* git.headCommit
      }).pipe(Effect.provide(gitIsolatedLayer(repository.directory)))

      const before = yield* Effect.gen(function* () {
        const git = yield* Git

        return yield* git.commitFile({ file: "package.json", message: "chore(release): v9.9.9" })
      }).pipe(Effect.provide(gitIsolatedLayer(repository.directory)))

      const error = yield* Effect.gen(function* () {
        const git = yield* Git

        return yield* git.commitFile({ file: "package.json", message: "chore(release): v9.9.10" })
      }).pipe(Effect.provide(gitIsolatedLayer(nested)), Effect.flip)

      const after = yield* enclosing

      expect(error).toBeInstanceOf(CommandFailed)
      expect(error.operation).toBe("commitFile")
      expect(error.message).toBe(
        "Git could not complete the release commit; check git status before running release version again",
      )
      expect(after).toBe(before)
    }),
  )
})
