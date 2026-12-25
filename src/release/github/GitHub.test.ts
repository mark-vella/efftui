import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Cause from "effect/Cause"
import * as Config from "effect/Config"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Schema from "effect/Schema"

import { BunCrypto, BunServices } from "@effect/platform-bun"
import * as FakeGitHub from "@efftui/release/testing/fake-github.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import * as GitHub from "./GitHub.ts"
import { AssetConflict, RequestFailed } from "./error.ts"
import { ReleaseId, Sha256 } from "./schema.ts"

const it = testEffect(FakeGitHub.fakeGitHubLayer)

const itWithoutToken = Option.none().pipe(FakeGitHub.fakeGitHubWithTokenLayer, testEffect)

const itUnconfigured = testEffect(
  GitHub.gitHubLayer.pipe(
    Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromUnknown({}))),
    Layer.provide([BunServices.layer, BunCrypto.layer]),
  ),
)

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

const sha256OfA = Sha256.make("ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb")

const sha256OfB = Sha256.make("3e23e8160039594a33894f6564e1b1348bbd7a0088d42c4acb73eeaed59c009d")

const archive = "efftui-linux-x64.tar.gz"

const localFile = Effect.fnUntraced(function* (contents: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped()
  const file = path.join(directory, archive)

  yield* fs.writeFileString(file, contents)

  return file
})

const requestLine = (request: { readonly method: string; readonly url: string }) => `${request.method} ${request.url}`

const answeredLine = (request: { readonly method: string; readonly url: string; readonly status: number }) =>
  `${requestLine(request)} ${request.status}`

describe("GitHub.ensureRelease", () => {
  it.live("creates a missing release once and reads it back on the next call", () =>
    Effect.gen(function* () {
      const github = yield* GitHub.GitHub
      const fake = yield* FakeGitHub.FakeGitHub

      const created = yield* github.ensureRelease({ tag: "v1.0.0", prerelease: false })
      const again = yield* github.ensureRelease({ tag: "v1.0.0", prerelease: false })
      const requests = yield* fake.requests
      const posts = Array.filter(requests, (request) => request.method === "POST")

      const bodies = yield* Effect.forEach(posts, (request) => decodeJson(request.body), { concurrency: 1 })

      expect(Array.map(requests, requestLine)).toEqual([
        "GET /repos/mark-vella/efftui/releases/tags/v1.0.0",
        "POST /repos/mark-vella/efftui/releases",
        "GET /repos/mark-vella/efftui/releases/tags/v1.0.0",
      ])
      expect(bodies).toEqual([
        { tag_name: "v1.0.0", name: "v1.0.0", generate_release_notes: true, prerelease: false, make_latest: "true" },
      ])
      expect(created.tag).toBe("v1.0.0")
      expect(again.id).toBe(created.id)
      expect(again.assets).toEqual([])
    }),
  )

  it.live("returns the release a lost create response already made", () =>
    Effect.gen(function* () {
      const github = yield* GitHub.GitHub
      const fake = yield* FakeGitHub.FakeGitHub

      yield* fake.storeNextReleaseThenAnswer(422)

      const release = yield* github.ensureRelease({ tag: "v1.0.0", prerelease: false })

      const requests = yield* fake.requests

      expect(release.tag).toBe("v1.0.0")
      expect(release.url).toBe("https://github.com/mark-vella/efftui/releases/tag/v1.0.0")
      expect(Array.map(requests, requestLine)).toEqual([
        "GET /repos/mark-vella/efftui/releases/tags/v1.0.0",
        "POST /repos/mark-vella/efftui/releases",
        "GET /repos/mark-vella/efftui/releases/tags/v1.0.0",
      ])
    }),
  )

  it.live("retries a create that failed after GitHub stored the release and returns that one release", () =>
    Effect.gen(function* () {
      const github = yield* GitHub.GitHub
      const fake = yield* FakeGitHub.FakeGitHub

      yield* fake.storeNextReleaseThenAnswer(502)

      const release = yield* github.ensureRelease({ tag: "v1.0.0", prerelease: false })
      const again = yield* github.ensureRelease({ tag: "v1.0.0", prerelease: false })

      const requests = yield* fake.requests

      expect(Array.map(requests, answeredLine)).toEqual([
        "GET /repos/mark-vella/efftui/releases/tags/v1.0.0 404",
        "POST /repos/mark-vella/efftui/releases 502",
        "POST /repos/mark-vella/efftui/releases 422",
        "GET /repos/mark-vella/efftui/releases/tags/v1.0.0 200",
        "GET /repos/mark-vella/efftui/releases/tags/v1.0.0 200",
      ])
      expect([release.id, release.tag]).toEqual([ReleaseId.make(1), "v1.0.0"])
      expect(again.id).toBe(release.id)
    }),
  )
})

describe("GitHub.ensureAsset", () => {
  it.live("uploads a new asset as octet-stream to the release's upload URL", () =>
    Effect.gen(function* () {
      const github = yield* GitHub.GitHub
      const fake = yield* FakeGitHub.FakeGitHub
      const release = yield* github.ensureRelease({ tag: "v1.0.0", prerelease: false })

      const file = yield* localFile("a")

      const outcome = yield* github.ensureAsset(release, { name: archive, path: file, sha256: sha256OfA })
      const requests = yield* fake.requests
      const uploads = Array.filter(requests, (request) => request.url.startsWith("/uploads/"))
      const reread = yield* github.ensureRelease({ tag: "v1.0.0", prerelease: false })

      expect(outcome).toEqual(GitHub.AssetOutcome.Uploaded({ name: archive }))
      expect(
        Array.map(uploads, (request) => [
          requestLine(request),
          request.contentType,
          request.contentLength,
          request.body,
        ]),
      ).toEqual([
        [
          "POST /uploads/repos/mark-vella/efftui/releases/1/assets?name=efftui-linux-x64.tar.gz",
          "application/octet-stream",
          "1",
          "a",
        ],
      ])
      expect(Array.map(reread.assets, (asset) => [asset.name, asset.uploaded, asset.digest])).toEqual([
        [archive, true, Option.some(sha256OfA)],
      ])
    }),
  )

  it.live("leaves an uploaded asset with the same digest alone", () =>
    Effect.gen(function* () {
      const github = yield* GitHub.GitHub
      const fake = yield* FakeGitHub.FakeGitHub

      yield* fake.seedRelease("v1.0.0", [{ name: archive, state: "uploaded", content: "a" }])

      const release = yield* github.ensureRelease({ tag: "v1.0.0", prerelease: false })
      const file = yield* localFile("a")

      const outcome = yield* github.ensureAsset(release, { name: archive, path: file, sha256: sha256OfA })

      const requests = yield* fake.requests

      expect(outcome).toEqual(GitHub.AssetOutcome.AlreadyPresent({ name: archive }))
      expect(Array.map(requests, requestLine)).toEqual(["GET /repos/mark-vella/efftui/releases/tags/v1.0.0"])
    }),
  )

  it.live("refuses to replace an uploaded asset with different content", () =>
    Effect.gen(function* () {
      const github = yield* GitHub.GitHub
      const fake = yield* FakeGitHub.FakeGitHub

      yield* fake.seedRelease("v1.0.0", [{ name: archive, state: "uploaded", content: "a" }])

      const release = yield* github.ensureRelease({ tag: "v1.0.0", prerelease: false })
      const file = yield* localFile("b")

      const error = yield* github
        .ensureAsset(release, { name: archive, path: file, sha256: sha256OfB })
        .pipe(Effect.flip)

      const requests = yield* fake.requests

      expect(error).toEqual(AssetConflict.make({ asset: archive, local: sha256OfB, remote: sha256OfA }))
      expect(Function.pipe(error, Cause.fail, Cause.pretty)).toStartWith(
        "GitHub.AssetConflict: Release asset efftui-linux-x64.tar.gz was not replaced because its content differs",
      )
      expect(error.message).toBe(
        "Release asset efftui-linux-x64.tar.gz was not replaced because its content differs (local sha256:3e23e8160039594a33894f6564e1b1348bbd7a0088d42c4acb73eeaed59c009d, remote sha256:ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb). Ask the release owner to compare the local and published assets and decide which content to keep before continuing.",
      )
      expect(Array.map(requests, requestLine)).toEqual(["GET /repos/mark-vella/efftui/releases/tags/v1.0.0"])
    }),
  )

  it.live("deletes an unfinished upload and uploads the asset again", () =>
    Effect.gen(function* () {
      const github = yield* GitHub.GitHub
      const fake = yield* FakeGitHub.FakeGitHub

      yield* fake.seedRelease("v1.0.0", [{ name: archive, state: "open", content: "a" }])

      const release = yield* github.ensureRelease({ tag: "v1.0.0", prerelease: false })
      const file = yield* localFile("b")

      const outcome = yield* github.ensureAsset(release, { name: archive, path: file, sha256: sha256OfB })
      const reread = yield* github.ensureRelease({ tag: "v1.0.0", prerelease: false })

      const requests = yield* fake.requests

      expect(outcome).toEqual(GitHub.AssetOutcome.Uploaded({ name: archive }))
      expect(Array.map(requests, requestLine)).toEqual([
        "GET /repos/mark-vella/efftui/releases/tags/v1.0.0",
        "DELETE /repos/mark-vella/efftui/releases/assets/2",
        "POST /uploads/repos/mark-vella/efftui/releases/1/assets?name=efftui-linux-x64.tar.gz",
        "GET /repos/mark-vella/efftui/releases/tags/v1.0.0",
      ])
      expect(Array.map(reread.assets, (asset) => [asset.name, asset.uploaded, asset.digest])).toEqual([
        [archive, true, Option.some(sha256OfB)],
      ])
    }),
  )

  it.live("reconciles an upload that a stale release snapshot did not show", () =>
    Effect.gen(function* () {
      const github = yield* GitHub.GitHub
      const release = yield* github.ensureRelease({ tag: "v1.0.0", prerelease: false })
      const file = yield* localFile("a")

      const asset = { name: archive, path: file, sha256: sha256OfA }

      const first = yield* github.ensureAsset(release, asset)
      const retried = yield* github.ensureAsset(release, asset)

      expect([first, retried]).toEqual([
        GitHub.AssetOutcome.Uploaded({ name: archive }),
        GitHub.AssetOutcome.AlreadyPresent({ name: archive }),
      ])
    }),
  )
  it.live("reports an upload whose response was lost as already present", () =>
    Effect.gen(function* () {
      const github = yield* GitHub.GitHub
      const fake = yield* FakeGitHub.FakeGitHub
      const release = yield* github.ensureRelease({ tag: "v1.0.0", prerelease: false })
      const file = yield* localFile("a")

      yield* fake.storeNextAssetThenAnswer("uploaded", 502)

      const outcome = yield* github.ensureAsset(release, { name: archive, path: file, sha256: sha256OfA })
      const reread = yield* github.ensureRelease({ tag: "v1.0.0", prerelease: false })

      const requests = yield* fake.requests

      expect(outcome).toEqual(GitHub.AssetOutcome.AlreadyPresent({ name: archive }))
      expect(Function.pipe(requests, Array.drop(2), Array.map(answeredLine))).toEqual([
        "POST /uploads/repos/mark-vella/efftui/releases/1/assets?name=efftui-linux-x64.tar.gz 502",
        "POST /uploads/repos/mark-vella/efftui/releases/1/assets?name=efftui-linux-x64.tar.gz 422",
        "GET /repos/mark-vella/efftui/releases/tags/v1.0.0 200",
        "GET /repos/mark-vella/efftui/releases/tags/v1.0.0 200",
      ])
      expect(Array.map(reread.assets, (asset) => [asset.name, asset.uploaded, asset.digest])).toEqual([
        [archive, true, Option.some(sha256OfA)],
      ])
    }),
  )

  it.live("replaces an upload that a transient failure left open within the same call", () =>
    Effect.gen(function* () {
      const github = yield* GitHub.GitHub
      const fake = yield* FakeGitHub.FakeGitHub
      const release = yield* github.ensureRelease({ tag: "v1.0.0", prerelease: false })
      const file = yield* localFile("a")

      yield* fake.storeNextAssetThenAnswer("open", 502)

      const outcome = yield* github.ensureAsset(release, { name: archive, path: file, sha256: sha256OfA })
      const reread = yield* github.ensureRelease({ tag: "v1.0.0", prerelease: false })

      const requests = yield* fake.requests

      expect(outcome).toEqual(GitHub.AssetOutcome.Uploaded({ name: archive }))
      expect(Function.pipe(requests, Array.drop(2), Array.map(answeredLine))).toEqual([
        "POST /uploads/repos/mark-vella/efftui/releases/1/assets?name=efftui-linux-x64.tar.gz 502",
        "POST /uploads/repos/mark-vella/efftui/releases/1/assets?name=efftui-linux-x64.tar.gz 422",
        "GET /repos/mark-vella/efftui/releases/tags/v1.0.0 200",
        "DELETE /repos/mark-vella/efftui/releases/assets/2 204",
        "POST /uploads/repos/mark-vella/efftui/releases/1/assets?name=efftui-linux-x64.tar.gz 201",
        "GET /repos/mark-vella/efftui/releases/tags/v1.0.0 200",
      ])
      expect(Array.map(reread.assets, (asset) => [asset.name, asset.uploaded, asset.digest])).toEqual([
        [archive, true, Option.some(sha256OfA)],
      ])
    }),
  )
})

describe("GitHub requests", () => {
  it.live("reports a rejected token without revealing it", () =>
    Effect.gen(function* () {
      const github = yield* GitHub.GitHub
      const fake = yield* FakeGitHub.FakeGitHub

      yield* fake.answerEveryRequestWith(401)

      const error = yield* github
        .ensureRelease({ tag: "v1.0.0", prerelease: false })
        .pipe(Effect.catchTags({ ConfigError: Effect.die }), Effect.flip)

      const printed = [String(error), error.message, error.pipe(Cause.fail, Cause.pretty)].join("\n")

      expect(error).toBeInstanceOf(RequestFailed)
      expect([error.operation, error.status]).toEqual(["findRelease", 401])
      expect(error.message).toBe(
        "Could not read the GitHub release with HTTP 401: check EFFTUI_GITHUB_TOKEN has Contents write on the repository. Fix the reported cause, then rerun the same release github command with the same staged archives; existing releases and matching assets are reused.",
      )
      expect(printed).not.toContain(FakeGitHub.fakeToken)
    }),
  )

  it.live("reports an undecodable success body without an HTTP status", () =>
    Effect.gen(function* () {
      const github = yield* GitHub.GitHub
      const fake = yield* FakeGitHub.FakeGitHub

      yield* fake.answerEveryRequestWith(200)

      const error = yield* github
        .ensureRelease({ tag: "v1.0.0", prerelease: false })
        .pipe(Effect.catchTags({ ConfigError: Effect.die }), Effect.flip)

      expect(error).toBeInstanceOf(RequestFailed)
      expect([error.operation, error.status, error.message]).toEqual([
        "findRelease",
        undefined,
        "Could not read the GitHub release. Fix the reported cause, then rerun the same release github command with the same staged archives; existing releases and matching assets are reused.",
      ])
    }),
  )

  it.live("sends the token, API version and media type on every request", () =>
    Effect.gen(function* () {
      const github = yield* GitHub.GitHub
      const fake = yield* FakeGitHub.FakeGitHub

      yield* fake.seedRelease("v1.0.0", [{ name: archive, state: "open", content: "a" }])

      const release = yield* github.ensureRelease({ tag: "v1.0.0", prerelease: false })
      const file = yield* localFile("a")

      yield* github.ensureAsset(release, { name: archive, path: file, sha256: sha256OfA })
      yield* github.ensureRelease({ tag: "v1.1.0-rc.1", prerelease: true })

      const requests = yield* fake.requests

      expect(Array.map(requests, requestLine)).toEqual([
        "GET /repos/mark-vella/efftui/releases/tags/v1.0.0",
        "DELETE /repos/mark-vella/efftui/releases/assets/2",
        "POST /uploads/repos/mark-vella/efftui/releases/1/assets?name=efftui-linux-x64.tar.gz",
        "GET /repos/mark-vella/efftui/releases/tags/v1.1.0-rc.1",
        "POST /repos/mark-vella/efftui/releases",
      ])
      expect(Array.map(requests, (request) => [request.authorization, request.apiVersion, request.accept])).toEqual(
        Array.replicate(["Bearer github_pat_fake_0123456789abcdef", "2026-03-10", "application/vnd.github+json"], 5),
      )
    }),
  )
})

describe("GitHub configuration", () => {
  itWithoutToken.live("builds without a token and fails the first operation before it sends a request", () =>
    Effect.gen(function* () {
      const github = yield* GitHub.GitHub
      const fake = yield* FakeGitHub.FakeGitHub

      const error = yield* github.ensureRelease({ tag: "v1.0.0", prerelease: false }).pipe(Effect.flip)

      const requests = yield* fake.requests

      expect(error).toBeInstanceOf(Config.ConfigError)
      expect(error.message).toContain("EFFTUI_GITHUB_TOKEN")
      expect(requests).toEqual([])
    }),
  )

  itUnconfigured.live("builds with no GitHub settings and fails the operation that needs them", () =>
    Effect.gen(function* () {
      const github = yield* GitHub.GitHub

      const error = yield* github.ensureRelease({ tag: "v1.0.0", prerelease: false }).pipe(Effect.flip)

      expect(error).toBeInstanceOf(Config.ConfigError)
    }),
  )
})
