import { expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as String from "effect/String"

import { Git } from "@efftui/release/git/Git.ts"
import { AssetOutcome, GitHub } from "@efftui/release/github/GitHub.ts"
import { FakeGitHub, fakeGitHubLayer } from "@efftui/release/testing/fake-github.ts"
import { releaseServices } from "@efftui/release/testing/release-services.ts"
import { stubCheckout } from "@efftui/release/testing/stub-binary.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { Release, releaseLayer } from "./Release.ts"
import { StagedFileMissing, TagMismatch } from "./error.ts"
import { targets } from "./targets.ts"

const it = testEffect(Layer.mergeAll(releaseServices, fakeGitHubLayer))

const githubIn = (root: string, tag: string) =>
  Release.use((release) => release.github({ tag })).pipe(
    Effect.provide(releaseLayer(root).pipe(Layer.provide(Layer.mock(Git)({})))),
  )

const assetNames = ["efftui-darwin-arm64.tar.gz", "efftui-linux-arm64.tar.gz", "efftui-linux-x64.tar.gz", "SHA256SUMS"]

const checksums = Function.pipe(
  `
|ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb  efftui-darwin-arm64.tar.gz
|3e23e8160039594a33894f6564e1b1348bbd7a0088d42c4acb73eeaed59c009d  efftui-linux-arm64.tar.gz
|2e7d2c03a9507ae265ecf5b5356885a53393a2029d241394997265a1a25aefc6  efftui-linux-x64.tar.gz
`,
  String.stripMargin,
  String.trimStart,
)

const archivedCheckout = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const layout = yield* stubCheckout("9.9.9")

  yield* fs.makeDirectory(layout.artifacts, { recursive: true })

  yield* Effect.forEach(
    Array.zip(targets, ["a", "b", "c"]),
    ([target, contents]) => fs.writeFileString(layout.archive(target), contents),
    { concurrency: 1 },
  )

  return layout
})

it.live("creates the release, uploads the archives and their checksums, and a rerun uploads nothing", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const fake = yield* FakeGitHub
    const github = yield* GitHub
    const layout = yield* archivedCheckout

    const first = yield* githubIn(layout.root, "v9.9.9")

    const written = yield* fs.readFileString(layout.checksums)

    expect(written).toBe(checksums)
    expect(first.release.tag).toBe("v9.9.9")
    expect(first.assets).toEqual(Array.map(assetNames, (name) => AssetOutcome.Uploaded({ name })))

    const requestsBefore = yield* fake.requests
    const uploadsBefore = Array.filter(requestsBefore, (request) => request.url.startsWith("/uploads/")).length
    const rerun = yield* githubIn(layout.root, "v9.9.9")
    const requestsAfter = yield* fake.requests
    const uploadsAfter = Array.filter(requestsAfter, (request) => request.url.startsWith("/uploads/")).length
    const release = yield* github.ensureRelease({ tag: "v9.9.9", prerelease: false })

    expect(rerun.assets).toEqual(Array.map(assetNames, (name) => AssetOutcome.AlreadyPresent({ name })))
    expect([uploadsBefore, uploadsAfter]).toEqual([4, 4])
    expect(rerun.release.id).toBe(first.release.id)
    expect(Array.map(release.assets, (asset) => [asset.name, asset.uploaded])).toEqual(
      Array.map(assetNames, (name) => [name, true]),
    )
  }),
)

it.live("checks the tag against package.json before touching GitHub", () =>
  Effect.gen(function* () {
    const fake = yield* FakeGitHub
    const layout = yield* archivedCheckout

    const error = yield* githubIn(layout.root, "v9.9.8").pipe(Effect.flip)

    const requests = yield* fake.requests

    expect(error).toEqual(TagMismatch.make({ tag: "v9.9.8", version: "9.9.9" }))
    expect(requests).toEqual([])
  }),
)

it.live("names the archives that were not downloaded", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const fake = yield* FakeGitHub
    const layout = yield* archivedCheckout
    const [darwinArm64] = targets

    yield* fs.remove(layout.archive(darwinArm64))

    const error = yield* githubIn(layout.root, "v9.9.9").pipe(Effect.flip)

    const requests = yield* fake.requests

    expect(error).toEqual(StagedFileMissing.make({ names: ["efftui-darwin-arm64.tar.gz"] }))
    expect(Function.pipe(requests, Array.head, Option.isNone)).toBe(true)
  }),
)
