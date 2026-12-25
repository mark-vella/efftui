import * as Array from "effect/Array"
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Schema from "effect/Schema"
import { simpleGit } from "simple-git"
import type { SimpleGit, SimpleGitOptions } from "simple-git"

import { CommandFailed } from "./error.ts"

export const CommitSha = Schema.String.pipe(Schema.check(Schema.isPattern(/^[0-9a-f]{40}$/)), Schema.brand("CommitSha"))

export type CommitSha = typeof CommitSha.Type

export const BranchName = Schema.NonEmptyString.pipe(Schema.brand("BranchName"))

export type BranchName = typeof BranchName.Type

export const TagName = Schema.NonEmptyString.pipe(Schema.brand("TagName"))

export type TagName = typeof TagName.Type

export type WorktreeStatus = { readonly branch: Option.Option<BranchName>; readonly clean: boolean }

type Operation = CommandFailed["operation"]

const decodeCommitSha = Schema.decodeEffect(CommitSha)

const decodeCurrentBranch = Schema.decodeEffect(Schema.OptionFromNullOr(BranchName))

const pinnedConfig = [
  "column.ui=never",
  "color.ui=never",
  "log.showSignature=false",
  "i18n.logOutputEncoding=UTF-8",
  "push.followTags=false",
]

const everyNonZeroExitFails: SimpleGitOptions["errors"] = (error, { exitCode, stdOut, stdErr }) => {
  if (error !== undefined || exitCode === 0) {
    return error
  }

  const output = Buffer.concat([...stdOut, ...stdErr])

  return output.length > 0 ? output : Buffer.from(`git exited with code ${exitCode}`)
}

const plainGitEnvironment = [
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
  "GIT_SSH_COMMAND",
]

const make = Effect.fnUntraced(function* (
  options: Partial<SimpleGitOptions>,
  env: Option.Option<Record<string, string>>,
) {
  const client = yield* Effect.try({
    try: () => {
      const config = [...pinnedConfig, ...(options.config ?? [])]

      const git = simpleGit({
        ...options,
        config,
        allowConfig: Array.map(config, (entry) => entry.slice(0, entry.indexOf("="))),
        errors: everyNonZeroExitFails,
      })

      return Option.match(env, { onNone: () => git, onSome: (variables) => git.env(variables) })
    },
    catch: (cause) => CommandFailed.make({ operation: "open", cause }),
  })

  const use = <A>(operation: Operation, f: (git: SimpleGit) => Promise<A>) =>
    Effect.tryPromise({
      try: () => f(client),
      catch: (cause) => CommandFailed.make({ operation, cause }),
    })

  const commitOf = (operation: Operation, revision: string) =>
    use(operation, (git) => git.revparse([revision])).pipe(
      Effect.flatMap((output) =>
        decodeCommitSha(output.trim()).pipe(Effect.mapError((cause) => CommandFailed.make({ operation, cause }))),
      ),
    )

  const status = Effect.gen(function* () {
    const result = yield* use("status", (git) => git.status())

    const branch = yield* decodeCurrentBranch(result.detached ? null : result.current).pipe(
      Effect.mapError((cause) => CommandFailed.make({ operation: "status", cause })),
    )

    return { branch, clean: result.isClean() }
  }).pipe(Effect.withSpan("Git.status"))

  const headCommit = commitOf("headCommit", "HEAD").pipe(Effect.withSpan("Git.headCommit"))

  const headSubject = Effect.gen(function* () {
    const output = yield* use("headSubject", (git) => git.raw(["log", "-1", "--format=%s"]))

    return output.trim()
  }).pipe(Effect.withSpan("Git.headSubject"))

  const tagCommit = Effect.fn("Git.tagCommit")(function* (tag: TagName) {
    yield* Effect.annotateCurrentSpan({ tag })

    const tags = yield* use("tagCommit", (git) => git.tags())

    if (!Array.contains(tags.all, tag)) {
      return Option.none()
    }

    return yield* commitOf("tagCommit", `refs/tags/${tag}^{commit}`).pipe(Effect.asSome)
  })

  const commitFile = Effect.fn("Git.commitFile")(function* (input: {
    readonly file: string
    readonly message: string
  }) {
    yield* Effect.annotateCurrentSpan({ file: input.file })
    yield* use("commitFile", (git) => git.add(input.file))
    yield* use("commitFile", (git) => git.commit(input.message, [input.file]))

    return yield* commitOf("commitFile", "HEAD")
  })

  const unstageFile = Effect.fn("Git.unstageFile")(function* (file: string) {
    yield* Effect.annotateCurrentSpan({ file })
    yield* use("unstageFile", (git) => git.raw(["reset", "--quiet", "--", file]))
  })

  const createTag = Effect.fn("Git.createTag")(function* (input: { readonly tag: TagName; readonly message: string }) {
    yield* Effect.annotateCurrentSpan({ tag: input.tag })
    yield* use("createTag", (git) => git.addAnnotatedTag(input.tag, input.message))
  })

  const push = Effect.fn("Git.push")(function* (input: { readonly branch: BranchName; readonly tag: TagName }) {
    yield* Effect.annotateCurrentSpan({ branch: input.branch, tag: input.tag })
    yield* use("push", (git) =>
      git.raw([
        "push",
        "--atomic",
        "--no-follow-tags",
        "origin",
        `refs/heads/${input.branch}:refs/heads/${input.branch}`,
        `refs/tags/${input.tag}:refs/tags/${input.tag}`,
      ]),
    )
  })

  return Git.of({
    status,
    headCommit,
    headSubject,
    tagCommit,
    commitFile,
    unstageFile,
    createTag,
    push,
  })
})

const isolatedConfig = [
  "user.name=efftui-test",
  "user.email=test@efftui.invalid",
  "commit.gpgsign=false",
  "tag.gpgSign=false",
  "init.defaultBranch=main",
]

export class Git extends Context.Service<
  Git,
  {
    readonly status: Effect.Effect<WorktreeStatus, CommandFailed>
    readonly headCommit: Effect.Effect<CommitSha, CommandFailed>
    readonly headSubject: Effect.Effect<string, CommandFailed>
    readonly tagCommit: (tag: TagName) => Effect.Effect<Option.Option<CommitSha>, CommandFailed>
    readonly commitFile: (input: {
      readonly file: string
      readonly message: string
    }) => Effect.Effect<CommitSha, CommandFailed>
    readonly unstageFile: (file: string) => Effect.Effect<void, CommandFailed>
    readonly createTag: (input: {
      readonly tag: TagName
      readonly message: string
    }) => Effect.Effect<void, CommandFailed>
    readonly push: (input: { readonly branch: BranchName; readonly tag: TagName }) => Effect.Effect<void, CommandFailed>
  }
>()("@markvella/efftui/release/git/Git") {}

/**
 * The repository at `directory`, with the user's git configuration. That configuration cannot change the output this
 * service parses, nor which refs `push` sends or where they land on `origin`. The branch lands on the same branch and
 * the tag on the same tag, and nothing else is sent. It can still change the URL `origin` resolves to. Of the `GIT_*`
 * variables in the environment, only `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `GIT_COMMITTER_NAME`,
 * `GIT_COMMITTER_EMAIL` and `GIT_SSH_COMMAND` reach git.
 */
export const gitLayer = (directory: string) =>
  Layer.effect(Git, make({ baseDir: directory, allowEnvironment: plainGitEnvironment }, Option.none()))

/**
 * The repository at `directory`, isolated from the user's and system git configuration and from any repository
 * enclosing `directory`, for tests.
 */
export const gitIsolatedLayer = (directory: string) =>
  Layer.effect(
    Git,
    Effect.gen(function* () {
      const path = yield* Path.Path

      const executables = yield* Config.String("PATH").pipe(
        Effect.mapError((cause) => CommandFailed.make({ operation: "open", cause })),
      )

      return yield* make(
        {
          baseDir: directory,
          config: isolatedConfig,
          allowEnvironment: ["GIT_CONFIG_NOSYSTEM", "GIT_CEILING_DIRECTORIES"],
        },
        Option.some({
          PATH: executables,
          HOME: directory,
          XDG_CONFIG_HOME: directory,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(directory)),
        }),
      )
    }),
  )
