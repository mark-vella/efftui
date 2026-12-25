import * as Array from "effect/Array"
import * as Config from "effect/Config"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schedule from "effect/Schedule"
import * as Schema from "effect/Schema"
import * as SchemaTransformation from "effect/SchemaTransformation"
import * as String from "effect/String"
import * as FetchHttpClient from "effect/http/FetchHttpClient"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientRequest from "effect/http/HttpClientRequest"
import * as HttpClientResponse from "effect/http/HttpClientResponse"

import { AssetConflict, RequestFailed } from "./error.ts"
import * as GitHubSchema from "./schema.ts"

const Repository = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[\w.-]+\/[\w.-]+$/)),
  Schema.brand("GitHubRepository"),
)

const UploadUrl = Schema.String.pipe(
  Schema.decodeTo(
    Schema.URLFromString,
    SchemaTransformation.transform({ decode: String.replace(/\{[^}]*\}$/, ""), encode: Function.identity }),
  ),
)

const DigestSha256 = Schema.String.pipe(
  Schema.decodeTo(
    GitHubSchema.Sha256,
    SchemaTransformation.transform({
      decode: String.replace(/^sha256:/, ""),
      encode: (hex) => `sha256:${hex}`,
    }),
  ),
)

const decodeDigest = Schema.decodeUnknownOption(DigestSha256)

const AssetResponse = Schema.Struct({
  id: GitHubSchema.AssetId,
  name: Schema.String,
  state: Schema.String,
  digest: Schema.String.pipe(Schema.NullOr, Schema.optional),
})

const ReleaseResponse = Schema.Struct({
  id: GitHubSchema.ReleaseId,
  tag_name: Schema.String,
  html_url: Schema.String,
  upload_url: UploadUrl,
  assets: Schema.Array(AssetResponse),
})

export type RemoteAsset = {
  readonly id: GitHubSchema.AssetId
  readonly name: string
  readonly uploaded: boolean
  readonly digest: Option.Option<GitHubSchema.Sha256>
}

export type GitHubRelease = {
  readonly id: GitHubSchema.ReleaseId
  readonly tag: string
  readonly url: string
  readonly uploadUrl: URL
  readonly assets: ReadonlyArray<RemoteAsset>
}

export type LocalAsset = { readonly name: string; readonly path: string; readonly sha256: GitHubSchema.Sha256 }

export type AssetOutcome = Data.TaggedEnum<{
  Uploaded: { readonly name: string }
  AlreadyPresent: { readonly name: string }
}>

export const AssetOutcome = Data.taggedEnum<AssetOutcome>()

type Operation = RequestFailed["operation"]

type OnNameTaken = (
  response: HttpClientResponse.HttpClientResponse,
) => Effect.Effect<AssetOutcome, RequestFailed | AssetConflict | Config.ConfigError>

const apiVersion = "2026-03-10"

const releaseOf = (response: typeof ReleaseResponse.Type): GitHubRelease => ({
  id: response.id,
  tag: response.tag_name,
  url: response.html_url,
  uploadUrl: response.upload_url,
  assets: Array.map(response.assets, (asset) => ({
    id: asset.id,
    name: asset.name,
    uploaded: asset.state === "uploaded",
    digest: Option.fromNullishOr(asset.digest).pipe(Option.flatMap(decodeDigest)),
  })),
})

const decodeRelease = (operation: Operation) =>
  Function.flow(
    HttpClientResponse.schemaBodyJson(ReleaseResponse),
    Effect.mapBoth({ onSuccess: releaseOf, onFailure: (cause) => RequestFailed.make({ operation, cause }) }),
  )

const compare = (remote: RemoteAsset, local: LocalAsset): Effect.Effect<AssetOutcome, AssetConflict> =>
  Option.contains(remote.digest, local.sha256)
    ? Effect.succeed(AssetOutcome.AlreadyPresent({ name: local.name }))
    : AssetConflict.make({ asset: local.name, local: local.sha256, remote: Option.getOrUndefined(remote.digest) })

const assetNamed = (release: GitHubRelease, name: string) =>
  Array.findFirst(release.assets, (asset) => asset.name === name)

const unexpected = (operation: Operation) =>
  Effect.fnUntraced(function* (response: HttpClientResponse.HttpClientResponse) {
    const body = yield* response.text.pipe(
      Effect.tapError((error) => Effect.logDebug("The body of an unexpected GitHub reply could not be read", error)),
      Effect.orElseSucceed(() => ""),
    )

    return yield* RequestFailed.make({ operation, status: response.status, cause: body })
  })

const Settings = Config.all({
  token: Config.Redacted("EFFTUI_GITHUB_TOKEN"),
  repository: Config.schema(Repository, "GITHUB_REPOSITORY"),
  apiUrl: Config.URL("GITHUB_API_URL").pipe(Config.withDefault(new URL("https://api.github.com"))),
})

/**
 * The repository's GitHub releases. Both operations converge: calling either again after a success, a lost response
 * or a partial upload ends in the same state, and an uploaded asset is never replaced. The first operation reads
 * EFFTUI_GITHUB_TOKEN, GITHUB_REPOSITORY and GITHUB_API_URL; a missing or invalid value fails it with `ConfigError`.
 */
export class GitHub extends Context.Service<
  GitHub,
  {
    /** The release for `tag`, created with generated notes when it does not exist yet. */
    readonly ensureRelease: (input: {
      readonly tag: string
      readonly prerelease: boolean
    }) => Effect.Effect<GitHubRelease, RequestFailed | Config.ConfigError>
    /**
     * Uploads `asset` to `release` unless an asset with its name and SHA-256 is already there. An uploaded asset with
     * other content fails with `AssetConflict`; an unfinished upload is deleted and replaced.
     */
    readonly ensureAsset: (
      release: GitHubRelease,
      asset: LocalAsset,
    ) => Effect.Effect<AssetOutcome, RequestFailed | AssetConflict | Config.ConfigError>
  }
>()("@markvella/efftui/release/github/GitHub") {}

/** Requires HttpClient and FileSystem; reads its configuration on first use, not while the layer is built. */
export const gitHubWithoutDependenciesLayer = Layer.effect(
  GitHub,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const http = yield* HttpClient.HttpClient
    const configProvider = yield* ConfigProvider.ConfigProvider

    const connection = yield* Settings.parse(configProvider).pipe(
      Effect.map((settings) => ({
        releasesUrl: `${Function.pipe(settings.apiUrl.href, String.replace(/\/+$/, ""))}/repos/${settings.repository}/releases`,
        client: http.pipe(
          HttpClient.mapRequest(
            Function.flow(
              HttpClientRequest.bearerToken(settings.token),
              HttpClientRequest.setHeader("X-GitHub-Api-Version", apiVersion),
              HttpClientRequest.accept("application/vnd.github+json"),
            ),
          ),
          HttpClient.retryTransient({ schedule: Schedule.exponential("200 millis"), times: 3 }),
        ),
      })),
      Effect.cached,
    )

    const sendRequest = Effect.fnUntraced(function* (
      operation: Operation,
      request: HttpClientRequest.HttpClientRequest,
    ) {
      const { client } = yield* connection

      return yield* client.execute(request).pipe(Effect.mapError((cause) => RequestFailed.make({ operation, cause })))
    })

    const findRelease = Effect.fn("GitHub.findRelease")(function* (tag: string) {
      yield* Effect.annotateCurrentSpan({ tag })

      const { releasesUrl } = yield* connection
      const request = HttpClientRequest.get(`${releasesUrl}/tags/${encodeURIComponent(tag)}`)
      const response = yield* sendRequest("findRelease", request)

      return yield* HttpClientResponse.matchStatus(response, {
        200: Function.flow(decodeRelease("findRelease"), Effect.map(Option.some)),
        404: () => Effect.succeedNone,
        orElse: unexpected("findRelease"),
      })
    })

    const createRelease = Effect.fn("GitHub.createRelease")(function* (input: {
      readonly tag: string
      readonly prerelease: boolean
    }) {
      yield* Effect.annotateCurrentSpan({ tag: input.tag })

      const { releasesUrl } = yield* connection

      const request = HttpClientRequest.post(releasesUrl).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          tag_name: input.tag,
          name: input.tag,
          generate_release_notes: true,
          prerelease: input.prerelease,
          make_latest: input.prerelease ? "false" : "true",
        }),
      )

      const response = yield* sendRequest("createRelease", request)

      return yield* HttpClientResponse.matchStatus(response, {
        201: decodeRelease("createRelease"),
        422: Effect.fnUntraced(function* (taken) {
          const existing = yield* findRelease(input.tag).pipe(Effect.map(Option.getOrUndefined))

          if (existing !== undefined) {
            return existing
          }

          return yield* Function.pipe(taken, unexpected("createRelease"))
        }),
        orElse: unexpected("createRelease"),
      })
    })

    const ensureRelease = Effect.fn("GitHub.ensureRelease")(function* (input: {
      readonly tag: string
      readonly prerelease: boolean
    }) {
      const existing = yield* findRelease(input.tag).pipe(Effect.map(Option.getOrUndefined))

      if (existing !== undefined) {
        return existing
      }

      return yield* createRelease(input)
    })

    const uploadAsset = Effect.fn("GitHub.uploadAsset")(function* (
      release: GitHubRelease,
      input: {
        readonly asset: LocalAsset
        readonly onNameTaken: OnNameTaken
      },
    ) {
      const { asset, onNameTaken } = input

      yield* Effect.annotateCurrentSpan({ "asset.name": asset.name, "release.id": release.id })

      const bytes = yield* fs
        .readFile(asset.path)
        .pipe(Effect.mapError((cause) => RequestFailed.make({ operation: "uploadAsset", cause })))

      const request = HttpClientRequest.post(release.uploadUrl).pipe(
        HttpClientRequest.setUrlParam("name", asset.name),
        HttpClientRequest.bodyUint8Array(bytes, "application/octet-stream"),
      )

      const response = yield* sendRequest("uploadAsset", request)

      return yield* HttpClientResponse.matchStatus(response, {
        201: () => Effect.succeed(AssetOutcome.Uploaded({ name: asset.name })),
        422: onNameTaken,
        orElse: unexpected("uploadAsset"),
      })
    })

    const deleteAsset = Effect.fn("GitHub.deleteAsset")(function* (release: GitHubRelease, remote: RemoteAsset) {
      yield* Effect.annotateCurrentSpan({ "asset.name": remote.name, "release.id": release.id })

      const { releasesUrl } = yield* connection
      const response = yield* sendRequest("deleteAsset", HttpClientRequest.delete(`${releasesUrl}/assets/${remote.id}`))

      return yield* HttpClientResponse.matchStatus(response, {
        204: () => Effect.void,
        404: () => Effect.void,
        orElse: unexpected("deleteAsset"),
      })
    })

    const reconcileAsset = Effect.fnUntraced(function* (
      release: GitHubRelease,
      input: {
        readonly asset: LocalAsset
        readonly remote: Option.Option<RemoteAsset>
        readonly onNameTaken: OnNameTaken
      },
    ): Effect.fn.Return<AssetOutcome, RequestFailed | AssetConflict | Config.ConfigError> {
      const { asset, onNameTaken } = input
      const remote = Option.getOrUndefined(input.remote)

      if (remote === undefined) {
        return yield* uploadAsset(release, { asset, onNameTaken })
      }

      if (remote.uploaded) {
        return yield* compare(remote, asset)
      }

      yield* deleteAsset(release, remote)

      return yield* uploadAsset(release, { asset, onNameTaken })
    })

    const ensureAsset = Effect.fn("GitHub.ensureAsset")(function* (release: GitHubRelease, asset: LocalAsset) {
      const settleAfterReread: OnNameTaken = Effect.fnUntraced(function* () {
        const maybeCurrent = yield* findRelease(release.tag)

        return yield* reconcileAsset(release, {
          asset,
          remote: Option.flatMap(maybeCurrent, (current) => assetNamed(current, asset.name)),
          onNameTaken: unexpected("uploadAsset"),
        })
      })

      return yield* reconcileAsset(release, {
        asset,
        remote: assetNamed(release, asset.name),
        onNameTaken: settleAfterReread,
      })
    })

    return GitHub.of({ ensureRelease, ensureAsset })
  }),
)

/** Requires FileSystem; reads its configuration on first use, not while the layer is built. */
export const gitHubLayer = gitHubWithoutDependenciesLayer.pipe(Layer.provide(FetchHttpClient.layer))
