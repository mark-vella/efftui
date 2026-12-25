import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { InvalidPackageJson, InvalidTag, TagMismatch } from "./error.ts"

const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/

export const Version = Schema.String.pipe(Schema.check(Schema.isPattern(semver)), Schema.brand("Version"))

export type Version = typeof Version.Type

export const ReleaseTag = Schema.String.pipe(Schema.check(Schema.isPattern(/^v.+$/)), Schema.brand("ReleaseTag"))

export type ReleaseTag = typeof ReleaseTag.Type

export const Channel = Schema.Literals(["stable", "prerelease"])

export type Channel = typeof Channel.Type

export const RootPackage = Schema.Struct({
  name: Schema.Literal("@markvella/efftui"),
  version: Version,
  description: Schema.String,
  license: Schema.Literal("MIT"),
  repository: Schema.Struct({ type: Schema.Literal("git"), url: Schema.String }),
  homepage: Schema.String,
  bugs: Schema.Struct({ url: Schema.String }),
})

export type RootPackage = typeof RootPackage.Type

export type Release = { readonly version: Version; readonly channel: Channel }

export const releaseTag = (version: Version): ReleaseTag => ReleaseTag.make(`v${version}`)

const decodeTag = Schema.decodeUnknownOption(ReleaseTag)

const decodeRootPackage = Schema.decodeEffect(Schema.fromJsonString(RootPackage))

/** The release fields of the package.json `text` read from, or about to be written to, `file`. */
export const parseRootPackage = (input: { readonly text: string; readonly file: string }) =>
  decodeRootPackage(input.text).pipe(
    Effect.mapError((error) => InvalidPackageJson.make({ file: input.file, issue: error.message })),
  )

export const readRootPackage = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  const text = yield* fs.readFileString(file)

  return yield* parseRootPackage({ text, file })
})

/**
 * The release of `pkg`. A pushed `tag` must name its version (`v` plus the version); without one the release is
 * `pkg`'s own version.
 */
export const releaseOf = Effect.fnUntraced(function* (input: {
  readonly pkg: RootPackage
  readonly tag: Option.Option<string>
}) {
  const { pkg, tag } = input
  const release: Release = { version: pkg.version, channel: pkg.version.includes("-") ? "prerelease" : "stable" }

  if (Option.isNone(tag)) {
    return release
  }

  const maybeReleaseTag = decodeTag(tag.value)

  if (Option.isNone(maybeReleaseTag)) {
    return yield* InvalidTag.make({ tag: tag.value })
  }

  if (maybeReleaseTag.value !== releaseTag(pkg.version)) {
    return yield* TagMismatch.make({ tag: tag.value, version: pkg.version })
  }

  return release
})

export const distTag = (channel: Channel): "latest" | "next" =>
  Match.value(channel).pipe(
    Match.when("stable", () => "latest" as const),
    Match.when("prerelease", () => "next" as const),
    Match.exhaustive,
  )
