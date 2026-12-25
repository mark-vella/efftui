import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Path from "effect/Path"

import { Git } from "@efftui/release/git/Git.ts"
import { GitHub } from "@efftui/release/github/GitHub.ts"
import { FakeNpmRegistry, fakeNpmRegistryLayer } from "@efftui/release/testing/fake-npm-registry.ts"
import { releaseServices } from "@efftui/release/testing/release-services.ts"
import { stageStub, stubCheckout } from "@efftui/release/testing/stub-binary.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { PublishOutcome, Release, releaseLayer } from "./Release.ts"
import { CommandFailed, StagedFileMissing, TagMismatch, TarballMismatch } from "./error.ts"
import { Version } from "./model.ts"
import { targets } from "./targets.ts"

const it = testEffect(Layer.mergeAll(releaseServices, fakeNpmRegistryLayer))

const publishIn = (root: string, input: { readonly tag: Option.Option<string>; readonly dryRun: boolean }) =>
  Release.use((release) => release.publish(input)).pipe(
    Effect.provide(releaseLayer(root).pipe(Layer.provide([Layer.mock(Git)({}), Layer.mock(GitHub)({})]))),
  )

const [, linuxArm64, linuxX64] = targets

const version = Version.make("9.9.9")

const names = [
  "@markvella/efftui-darwin-arm64",
  "@markvella/efftui-linux-arm64",
  "@markvella/efftui-linux-x64",
  "@markvella/efftui",
]

const stagedRelease = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const registry = yield* FakeNpmRegistry
  const layout = yield* stubCheckout("9.9.9")

  yield* Effect.forEach(targets, (target) => stageStub(layout, target), { concurrency: 1, discard: true })
  yield* fs.writeFileString(path.join(layout.root, ".npmrc"), registry.npmrc)

  return layout
})

const putNames = Effect.gen(function* () {
  const registry = yield* FakeNpmRegistry
  const puts = yield* registry.puts

  return Array.map(puts, (put) => [put.name, put.version, put.distTags] as const)
})

describe("release publish", () => {
  it.live(
    "a tag for another version fails before any registry request",
    () =>
      Effect.gen(function* () {
        const registry = yield* FakeNpmRegistry
        const layout = yield* stagedRelease

        const error = yield* publishIn(layout.root, { tag: Option.some("v9.9.8"), dryRun: false }).pipe(Effect.flip)

        const requests = yield* registry.requests

        expect(error).toEqual(TagMismatch.make({ tag: "v9.9.8", version: "9.9.9" }))
        expect(requests).toEqual([])
      }),
    60_000,
  )

  it.live(
    "refuses to publish anything while a platform tarball is missing",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const layout = yield* stagedRelease

        yield* fs.remove(layout.platformTarball(linuxArm64, version))

        const error = yield* publishIn(layout.root, { tag: Option.none(), dryRun: false }).pipe(Effect.flip)

        const puts = yield* putNames

        expect(error).toEqual(StagedFileMissing.make({ names: ["@markvella/efftui-linux-arm64"] }))
        expect(puts).toEqual([])
      }),
    60_000,
  )

  it.live(
    "refuses to publish anything when a tarball holds another version",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const layout = yield* stagedRelease
        const older = yield* stubCheckout("9.9.8")
        const staged = yield* stageStub(older, linuxX64)

        yield* fs.copyFile(staged.platformTarball, layout.platformTarball(linuxX64, version))

        const error = yield* publishIn(layout.root, { tag: Option.some("v9.9.9"), dryRun: false }).pipe(Effect.flip)

        const puts = yield* putNames

        expect(error).toEqual(
          TarballMismatch.make({
            file: "markvella-efftui-linux-x64-9.9.9.tgz",
            expected: "@markvella/efftui-linux-x64@9.9.9",
            actual: "@markvella/efftui-linux-x64@9.9.8",
          }),
        )
        expect(puts).toEqual([])
      }),
    60_000,
  )

  it.live(
    "publishes the platform packages in name order with the launcher last, and a rerun publishes nothing",
    () =>
      Effect.gen(function* () {
        const layout = yield* stagedRelease

        const first = yield* publishIn(layout.root, { tag: Option.some("v9.9.9"), dryRun: false })

        const puts = yield* putNames

        expect(first).toEqual(Array.map(names, (name) => PublishOutcome.Published({ name })))
        expect(puts).toEqual(Array.map(names, (name) => [name, "9.9.9", ["latest"]]))

        const registry = yield* FakeNpmRegistry
        const requestsBefore = yield* registry.requests
        const before = requestsBefore.length
        const second = yield* publishIn(layout.root, { tag: Option.some("v9.9.9"), dryRun: false })

        const requests = yield* registry.requests

        expect(second).toEqual(Array.map(names, (name) => PublishOutcome.AlreadyPublished({ name })))
        expect(Array.drop(requests, before)).toEqual([
          "GET /@markvella%2fefftui-darwin-arm64/9.9.9",
          "GET /@markvella%2fefftui-linux-arm64/9.9.9",
          "GET /@markvella%2fefftui-linux-x64/9.9.9",
          "GET /@markvella%2fefftui/9.9.9",
        ])
      }),
    60_000,
  )

  it.live(
    "after a publish fails partway, a rerun publishes only the remaining packages",
    () =>
      Effect.gen(function* () {
        const registry = yield* FakeNpmRegistry
        const layout = yield* stagedRelease

        yield* registry.rejectPut(3)

        const error = yield* publishIn(layout.root, { tag: Option.none(), dryRun: false }).pipe(Effect.flip)

        const failedPuts = yield* putNames

        expect(error).toBeInstanceOf(CommandFailed)
        expect(failedPuts).toEqual(Array.map(Array.take(names, 3), (name) => [name, "9.9.9", ["latest"]]))

        const rerun = yield* publishIn(layout.root, { tag: Option.none(), dryRun: false })

        const allPuts = yield* putNames

        expect(rerun).toEqual([
          PublishOutcome.AlreadyPublished({ name: "@markvella/efftui-darwin-arm64" }),
          PublishOutcome.AlreadyPublished({ name: "@markvella/efftui-linux-arm64" }),
          PublishOutcome.Published({ name: "@markvella/efftui-linux-x64" }),
          PublishOutcome.Published({ name: "@markvella/efftui" }),
        ])
        expect(Array.map(Array.drop(allPuts, 3), ([name]) => name)).toEqual([
          "@markvella/efftui-linux-x64",
          "@markvella/efftui",
        ])
      }),
    60_000,
  )

  it.live(
    "a dry run checks every package and publishes none",
    () =>
      Effect.gen(function* () {
        const layout = yield* stagedRelease

        const outcomes = yield* publishIn(layout.root, { tag: Option.none(), dryRun: true })

        const puts = yield* putNames

        expect(outcomes).toEqual(Array.map(names, (name) => PublishOutcome.DryRun({ name, alreadyPublished: false })))
        expect(puts).toEqual([])
      }),
    60_000,
  )

  it.live(
    "a dry run still checks every package with npm when the registry already holds the version",
    () =>
      Effect.gen(function* () {
        const registry = yield* FakeNpmRegistry
        const layout = yield* stagedRelease

        yield* publishIn(layout.root, { tag: Option.none(), dryRun: false })

        const requestsBefore = yield* registry.requests
        const before = requestsBefore.length
        const outcomes = yield* publishIn(layout.root, { tag: Option.none(), dryRun: true })

        const requests = yield* registry.requests
        const puts = yield* putNames

        expect(outcomes).toEqual(Array.map(names, (name) => PublishOutcome.DryRun({ name, alreadyPublished: true })))
        expect(Array.dedupe(Array.drop(requests, before))).toEqual([
          "GET /@markvella%2fefftui-darwin-arm64/9.9.9",
          "GET /@markvella%2fefftui-darwin-arm64",
          "GET /@markvella%2fefftui-linux-arm64/9.9.9",
          "GET /@markvella%2fefftui-linux-arm64",
          "GET /@markvella%2fefftui-linux-x64/9.9.9",
          "GET /@markvella%2fefftui-linux-x64",
          "GET /@markvella%2fefftui/9.9.9",
          "GET /@markvella%2fefftui",
        ])
        expect(puts).toEqual(Array.map(names, (name) => [name, "9.9.9", ["latest"]]))
      }),
    60_000,
  )

  it.live(
    "a dry run says npm already has a version the registry holds as deprecated, which npm itself would accept",
    () =>
      Effect.gen(function* () {
        const registry = yield* FakeNpmRegistry
        const layout = yield* stagedRelease

        yield* publishIn(layout.root, { tag: Option.none(), dryRun: false })
        yield* Effect.forEach(names, (name) => registry.deprecate(name, "9.9.9"), { concurrency: 1, discard: true })

        const outcomes = yield* publishIn(layout.root, { tag: Option.none(), dryRun: true })

        const puts = yield* putNames

        expect(outcomes).toEqual(Array.map(names, (name) => PublishOutcome.DryRun({ name, alreadyPublished: true })))
        expect(puts).toEqual(Array.map(names, (name) => [name, "9.9.9", ["latest"]]))
      }),
    60_000,
  )

  it.live(
    "reads the registry from the caller's config, not from the config its layer was built with",
    () =>
      Effect.gen(function* () {
        const layout = yield* stagedRelease

        const builtElsewhere = releaseLayer(layout.root).pipe(
          Layer.provide([
            Layer.mock(Git)({}),
            Layer.mock(GitHub)({}),
            // Private to the layer on purpose: publish must read the caller's config, not this one.
            ConfigProvider.layer(ConfigProvider.fromUnknown({ EFFTUI_NPM_REGISTRY: "http://127.0.0.1:9/" })),
          ]),
        )

        const outcomes = yield* Release.use((release) => release.publish({ tag: Option.none(), dryRun: false })).pipe(
          Effect.provide(builtElsewhere),
        )

        const puts = yield* putNames

        expect(outcomes).toEqual(Array.map(names, (name) => PublishOutcome.Published({ name })))
        expect(puts).toEqual(Array.map(names, (name) => [name, "9.9.9", ["latest"]]))
      }),
    60_000,
  )
})
