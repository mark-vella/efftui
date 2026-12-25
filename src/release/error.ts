import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Schema from "effect/Schema"

import { CommitSha } from "./git/Git.ts"

export class TagMismatch extends Schema.TaggedError<TagMismatch, { readonly brand: unique symbol }>()(
  "Release.TagMismatch",
  {
    tag: Schema.String,
    version: Schema.String,
  },
) {
  override get message() {
    return `Tag ${this.tag} does not match package.json version ${this.version}; expected v${this.version}`
  }
}

export class InvalidTag extends Schema.TaggedError<InvalidTag, { readonly brand: unique symbol }>()(
  "Release.InvalidTag",
  {
    tag: Schema.String,
  },
) {
  override get message() {
    return `Tag ${this.tag} is not a release tag; expected v<version>`
  }
}

export class InvalidPackageJson extends Schema.TaggedError<InvalidPackageJson, { readonly brand: unique symbol }>()(
  "Release.InvalidPackageJson",
  {
    file: Schema.String,
    issue: Schema.String,
  },
) {
  override get message() {
    return `Invalid ${this.file}: ${this.issue}`
  }
}

export class UnsupportedHost extends Schema.TaggedError<UnsupportedHost, { readonly brand: unique symbol }>()(
  "Release.UnsupportedHost",
  {
    platform: Schema.String,
    arch: Schema.String,
  },
) {
  override get message() {
    return `efftui is not built for ${this.platform}-${this.arch}`
  }
}

export class CommandFailed extends Schema.TaggedError<CommandFailed, { readonly brand: unique symbol }>()(
  "Release.CommandFailed",
  {
    command: Schema.String,
    detail: Schema.String,
    cause: Schema.Defect().pipe(Schema.optional),
  },
) {
  override get message() {
    const recovery =
      this.command === "npm publish"
        ? "\nPublication may be incomplete. Fix the reported cause, then rerun the same release publish command with the same staged tarballs; publishing skips versions already present."
        : ""

    return `${this.command} failed: ${this.detail}${recovery}`
  }
}

export class StagedFileMissing extends Schema.TaggedError<StagedFileMissing, { readonly brand: unique symbol }>()(
  "Release.StagedFileMissing",
  {
    names: Schema.Array(Schema.String),
  },
) {
  override get message() {
    return `Staged files are missing for ${Array.join(this.names, ", ")}; build and download every target first`
  }
}

export class TarballMismatch extends Schema.TaggedError<TarballMismatch, { readonly brand: unique symbol }>()(
  "Release.TarballMismatch",
  {
    file: Schema.String,
    expected: Schema.String,
    actual: Schema.String,
  },
) {
  override get message() {
    return `Publication stopped before uploading packages: ${this.file} holds ${this.actual}, expected ${this.expected}. Stage the tarballs for the intended release version again.`
  }
}

export class RegistryUnavailable extends Schema.TaggedError<RegistryUnavailable, { readonly brand: unique symbol }>()(
  "Release.RegistryUnavailable",
  {
    packageName: Schema.String,
    status: Schema.Int.pipe(Schema.optional),
    cause: Schema.Defect(),
  },
) {
  override get message() {
    return `The npm registry did not say whether ${this.packageName} is published${
      this.status === undefined ? "" : ` (HTTP ${this.status})`
    }. Check registry access, then rerun the same release publish command with the same staged tarballs; publishing skips versions already present.`
  }
}

export class SmokeFailed extends Schema.TaggedError<SmokeFailed, { readonly brand: unique symbol }>()(
  "Release.SmokeFailed",
  {
    step: Schema.String,
    detail: Schema.String,
  },
) {
  override get message() {
    return `Smoke step ${this.step} failed: ${this.detail}`
  }
}

export class PortUnavailable extends Schema.TaggedError<PortUnavailable, { readonly brand: unique symbol }>()(
  "Release.PortUnavailable",
  {
    port: Schema.Int,
    cause: Schema.Defect(),
  },
) {
  override get message() {
    return `Port ${this.port} on 127.0.0.1 could not be bound; another process may hold it`
  }
}

export class CheckFailed extends Schema.TaggedError<CheckFailed, { readonly brand: unique symbol }>()(
  "Release.CheckFailed",
  {
    check: Schema.String,
    exitCode: Schema.Int,
  },
) {
  override get message() {
    return `Release check ${this.check} exited with ${this.exitCode}; its output is above. Fix it and run release check again`
  }
}

export class DirtyWorktree extends Schema.TaggedError<DirtyWorktree, { readonly brand: unique symbol }>()(
  "Release.DirtyWorktree",
  {},
) {
  override get message() {
    return "The worktree has uncommitted changes; commit or stash them before versioning"
  }
}

export class NotOnMain extends Schema.TaggedError<NotOnMain, { readonly brand: unique symbol }>()("Release.NotOnMain", {
  branch: Schema.String,
}) {
  override get message() {
    return `Release versions are cut on main, not ${this.branch}`
  }
}

export class TagExists extends Schema.TaggedError<TagExists, { readonly brand: unique symbol }>()("Release.TagExists", {
  tag: Schema.String,
}) {
  override get message() {
    return `Tag ${this.tag} already exists; the requested version and tag do not match the current release state. Check package.json and the tag's commit before choosing a release version.`
  }
}

export class VersionUnchanged extends Schema.TaggedError<VersionUnchanged, { readonly brand: unique symbol }>()(
  "Release.VersionUnchanged",
  {
    version: Schema.String,
  },
) {
  override get message() {
    return `package.json is already at ${this.version} but no tag v${this.version} exists at HEAD`
  }
}

export class TagNotCreated extends Schema.TaggedError<TagNotCreated, { readonly brand: unique symbol }>()(
  "Release.TagNotCreated",
  {
    tag: Schema.String,
    commit: CommitSha,
    cause: Schema.Defect(),
  },
) {
  override get message() {
    return `Could not tag release commit ${this.commit} as ${this.tag}; fix the cause and run release version again, which tags that commit`
  }
}

export type NoticeProblem = typeof NoticeProblem.Type

export const NoticeProblem = Schema.TaggedUnion({
  Unlisted: { packageName: Schema.String, version: Schema.String },
  VersionMismatch: { packageName: Schema.String, installed: Schema.String, recorded: Schema.String },
  NotShipped: { packageName: Schema.String },
  ClaimNotShipped: { entryName: Schema.String, file: Schema.String },
  UnclaimedAsset: { packageName: Schema.String, file: Schema.String },
  UnrecordedInline: { packageName: Schema.String, file: Schema.String, inlined: Schema.String },
  UnaccountedNotice: { packageName: Schema.String, file: Schema.String },
  UnclaimedOwnNotice: { file: Schema.String },
  MissingText: { entryName: Schema.String, file: Schema.String },
})

const describeProblem = NoticeProblem.match({
  Unlisted: (problem) => `${problem.packageName}@${problem.version} ships but has no inventory entry for this target`,
  VersionMismatch: (problem) =>
    `${problem.packageName} ships at ${problem.installed} but the inventory records ${problem.recorded}`,
  NotShipped: (problem) => `${problem.packageName} has an inventory entry for this target but does not ship`,
  ClaimNotShipped: (problem) => `${problem.entryName} claims ${problem.file}, which does not ship`,
  UnclaimedAsset: (problem) => `${problem.packageName}/${problem.file} is embedded but no inventory entry claims it`,
  UnrecordedInline: (problem) =>
    `${problem.packageName}/${problem.file} inlines ${problem.inlined}, which is not a recorded nested component at that version`,
  UnaccountedNotice: (problem) =>
    `${problem.packageName}/${problem.file} carries a copyright or license notice the inventory does not account for`,
  UnclaimedOwnNotice: (problem) =>
    `efftui's own ${problem.file} carries a copyright or license notice that no adaptation in the inventory claims`,
  MissingText: (problem) => `${problem.entryName} names license text ${problem.file}, which does not exist`,
})

export class NoticeInventoryMismatch extends Schema.TaggedError<
  NoticeInventoryMismatch,
  { readonly brand: unique symbol }
>()("Release.NoticeInventoryMismatch", { target: Schema.String, problems: Schema.Array(NoticeProblem) }) {
  override get message() {
    return `Third-party notices for ${this.target} are incomplete:\n${Function.pipe(
      this.problems,
      Array.map((problem) => `- ${describeProblem(problem)}`),
      Array.join("\n"),
    )}\nUpdate src/release/notices/inventory.ts and its texts; docs/third-party-notices.md explains each entry.`
  }
}

export class LauncherNotSelfContained extends Schema.TaggedError<
  LauncherNotSelfContained,
  { readonly brand: unique symbol }
>()("Release.LauncherNotSelfContained", { inputs: Schema.Array(Schema.String) }) {
  override get message() {
    return `The launcher bundles third-party code from ${Array.join(this.inputs, ", ")}; it must import only node: built-ins, because its package carries no third-party notices`
  }
}

export class StagedContentMismatch extends Schema.TaggedError<
  StagedContentMismatch,
  { readonly brand: unique symbol }
>()("Release.StagedContentMismatch", { artifact: Schema.String, entry: Schema.String }) {
  override get message() {
    return `${this.artifact} does not hold ${this.entry} as staged; npm pack or tar left it out, so rename or remove that file under licenses/`
  }
}
