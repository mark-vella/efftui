import * as Array from "effect/Array"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import * as Digest from "effect/crypto/Digest"
import * as Hex from "effect/encoding/Hex"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServer from "effect/http/HttpServer"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"

import { BunCrypto, BunHttpServer } from "@effect/platform-bun"
import { gitHubLayer } from "@efftui/release/github/GitHub.ts"

export const fakeToken = "github_pat_fake_0123456789abcdef"

export const fakeRepository = "mark-vella/efftui"

export type RecordedRequest = {
  readonly method: string
  readonly url: string
  readonly authorization: string | undefined
  readonly accept: string | undefined
  readonly apiVersion: string | undefined
  readonly contentType: string | undefined
  readonly contentLength: string | undefined
  readonly body: string
  readonly status: number
}

export type AssetState = "uploaded" | "open"

export type SeededAsset = { readonly name: string; readonly state: AssetState; readonly content: string }

type StoredAsset = {
  readonly id: number
  readonly name: string
  readonly state: AssetState
  readonly digest: string | null
}

type StoredRelease = {
  readonly id: number
  readonly tag: string
  readonly prerelease: boolean
  readonly assets: ReadonlyArray<StoredAsset>
}

type State = {
  readonly nextId: number
  readonly releases: ReadonlyArray<StoredRelease>
  readonly requests: ReadonlyArray<RecordedRequest>
  readonly everyRequestStatus: Option.Option<number>
  readonly nextCreateStatus: Option.Option<number>
  readonly nextUpload: Option.Option<{ readonly state: AssetState; readonly status: number }>
}

const CreateReleaseBody = Schema.Struct({ tag_name: Schema.String, prerelease: Schema.Boolean })

const alreadyExists = (resource: string, field: string) =>
  HttpServerResponse.jsonUnsafe(
    { message: "Validation Failed", errors: [{ resource, code: "already_exists", field }] },
    { status: 422 },
  )

const notFound = HttpServerResponse.jsonUnsafe({ message: "Not Found" }, { status: 404 })

const serverError = (status: number) => HttpServerResponse.jsonUnsafe({ message: "Server Error" }, { status })

const badContentLength = HttpServerResponse.jsonUnsafe({ message: "Bad Content-Length" }, { status: 400 })

/**
 * A local GitHub REST server for releases and their assets, serving the four endpoints `GitHub` calls. It records every
 * request with the status it answered, rejects an upload without a matching Content-Length as GitHub does, and can be
 * told to fail, including after it has stored the release or asset. Its layer also provides `GitHub` configured against
 * it with `fakeToken`, and the Bun platform services; `layerWithToken` configures `GitHub` with another token or none.
 */
export class FakeGitHub extends Context.Service<
  FakeGitHub,
  {
    readonly requests: Effect.Effect<ReadonlyArray<RecordedRequest>>
    readonly seedRelease: (tag: string, assets: ReadonlyArray<SeededAsset>) => Effect.Effect<void>
    readonly answerEveryRequestWith: (status: number) => Effect.Effect<void>
    readonly storeNextReleaseThenAnswer: (status: number) => Effect.Effect<void>
    readonly storeNextAssetThenAnswer: (state: AssetState, status: number) => Effect.Effect<void>
  }
>()("@markvella/efftui/release/testing/fake-github/FakeGitHub") {}

export const fakeGitHubWithTokenLayer = (maybeToken: Option.Option<string>) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const crypto = yield* Digest.Digest
      const baseUrl = yield* HttpServer.addressFormattedWith(Effect.succeed)

      const state = yield* Ref.make<State>({
        nextId: 1,
        releases: [],
        requests: [],
        everyRequestStatus: Option.none(),
        nextCreateStatus: Option.none(),
        nextUpload: Option.none(),
      })

      const digestOf = (bytes: Uint8Array) =>
        crypto.digest(Digest.sha256, bytes).pipe(
          Effect.map((digest) => `sha256:${Hex.encode(digest)}`),
          Effect.orDie,
        )

      const releaseJson = (release: StoredRelease) => ({
        id: release.id,
        tag_name: release.tag,
        html_url: `https://github.com/${fakeRepository}/releases/tag/${release.tag}`,
        upload_url: `${baseUrl}/uploads/repos/${fakeRepository}/releases/${release.id}/assets{?name,label}`,
        prerelease: release.prerelease,
        assets: release.assets,
      })

      const insertRelease = (
        tag: string,
        input: {
          readonly prerelease: boolean
          readonly assets: ReadonlyArray<Omit<StoredAsset, "id">>
        },
      ) => {
        const { prerelease, assets } = input

        return Ref.modify(state, (current): [StoredRelease, State] => {
          const release = {
            id: current.nextId,
            tag,
            prerelease,
            assets: Array.map(assets, (asset, index) => ({ ...asset, id: current.nextId + index + 1 })),
          }

          return [
            release,
            { ...current, nextId: current.nextId + assets.length + 1, releases: [...current.releases, release] },
          ]
        })
      }

      const releaseByTag = (tag: string) =>
        Ref.get(state).pipe(
          Effect.map((current) => Array.findFirst(current.releases, (release) => release.tag === tag)),
        )

      const findRelease = Effect.gen(function* () {
        const { tag = "" } = yield* HttpRouter.params
        const maybeRelease = yield* releaseByTag(tag)

        return Option.match(maybeRelease, {
          onNone: () => notFound,
          onSome: (found) => HttpServerResponse.jsonUnsafe(releaseJson(found)),
        })
      })

      const createRelease = Effect.gen(function* () {
        const body = yield* HttpServerRequest.schemaBodyJson(CreateReleaseBody)
        const maybeExisting = yield* releaseByTag(body.tag_name)

        if (Option.isSome(maybeExisting)) {
          return alreadyExists("Release", "tag_name")
        }

        const release = yield* insertRelease(body.tag_name, { prerelease: body.prerelease, assets: [] })

        const maybeAnswer = yield* Ref.modify(state, (current): [Option.Option<number>, State] => [
          current.nextCreateStatus,
          { ...current, nextCreateStatus: Option.none() },
        ])

        return Option.match(maybeAnswer, {
          onNone: () => HttpServerResponse.jsonUnsafe(releaseJson(release), { status: 201 }),
          onSome: (status) => (status === 422 ? alreadyExists("Release", "tag_name") : serverError(status)),
        })
      })

      const deleteAsset = Effect.gen(function* () {
        const { id = "" } = yield* HttpRouter.params

        const deleted = yield* Ref.modify(state, (current): [boolean, State] => {
          const releases = Array.map(current.releases, (release) => ({
            ...release,
            assets: Array.filter(release.assets, (asset) => `${asset.id}` !== id),
          }))

          const before = Array.flatMap(current.releases, (release) => release.assets).length
          const after = Array.flatMap(releases, (release) => release.assets).length

          return [after < before, { ...current, releases }]
        })

        return deleted ? HttpServerResponse.empty({ status: 204 }) : notFound
      })

      const uploadAsset = Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const { id = "" } = yield* HttpRouter.params
        const { name } = yield* HttpServerRequest.schemaSearchParams(Schema.Struct({ name: Schema.String }))
        const bytes = yield* request.arrayBuffer

        if (
          request.headers["transfer-encoding"] === "chunked" ||
          request.headers["content-length"] !== `${bytes.byteLength}`
        ) {
          return badContentLength
        }

        const digest = yield* digestOf(new Uint8Array(bytes))
        const current = yield* Ref.get(state)

        const release = Array.findFirst(current.releases, (candidate) => `${candidate.id}` === id).pipe(
          Option.getOrUndefined,
        )

        if (release === undefined) {
          return notFound
        }

        if (Array.some(release.assets, (asset) => asset.name === name)) {
          return alreadyExists("ReleaseAsset", "name")
        }

        const [asset, maybeAnswer] = yield* Ref.modify(
          state,
          (latest): [readonly [StoredAsset, Option.Option<number>], State] => {
            const assetState = Option.match(latest.nextUpload, {
              onNone: (): AssetState => "uploaded",
              onSome: (next) => next.state,
            })

            const stored: StoredAsset = {
              id: latest.nextId,
              name,
              state: assetState,
              digest: assetState === "uploaded" ? digest : null,
            }

            const releases = Array.map(latest.releases, (candidate) =>
              candidate.id === release.id ? { ...candidate, assets: [...candidate.assets, stored] } : candidate,
            )

            return [
              [stored, Option.map(latest.nextUpload, (next) => next.status)],
              { ...latest, nextId: latest.nextId + 1, releases, nextUpload: Option.none() },
            ]
          },
        )

        return Option.match(maybeAnswer, {
          onNone: () => HttpServerResponse.jsonUnsafe(asset, { status: 201 }),
          onSome: serverError,
        })
      })

      const record = Effect.fnUntraced(function* <E, R>(
        app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
      ) {
        const request = yield* HttpServerRequest.HttpServerRequest
        const body = yield* request.arrayBuffer.pipe(Effect.orDie)

        const { everyRequestStatus } = yield* Ref.get(state)

        const response = yield* Option.match(everyRequestStatus, {
          onNone: () => app,
          onSome: (code) =>
            Effect.succeed(HttpServerResponse.jsonUnsafe({ message: "Bad credentials" }, { status: code })),
        })

        const recorded: RecordedRequest = {
          method: request.method,
          url: request.url,
          authorization: request.headers["authorization"],
          accept: request.headers["accept"],
          apiVersion: request.headers["x-github-api-version"],
          contentType: request.headers["content-type"],
          contentLength: request.headers["content-length"],
          body: new TextDecoder().decode(body),
          status: response.status,
        }

        yield* Ref.update(state, (current) => ({ ...current, requests: [...current.requests, recorded] }))

        return response
      })

      const routes = HttpRouter.addAll([
        HttpRouter.route("GET", "/repos/:owner/:repo/releases/tags/:tag", findRelease),
        HttpRouter.route("POST", "/repos/:owner/:repo/releases", createRelease),
        HttpRouter.route("DELETE", "/repos/:owner/:repo/releases/assets/:id", deleteAsset),
        HttpRouter.route("POST", "/uploads/repos/:owner/:repo/releases/:id/assets", uploadAsset),
      ])

      const seedRelease = Effect.fn("FakeGitHub.seedRelease")(function* (
        tag: string,
        assets: ReadonlyArray<SeededAsset>,
      ) {
        const stored = yield* Effect.forEach(
          assets,
          (asset): Effect.Effect<Omit<StoredAsset, "id">> =>
            asset.state === "uploaded"
              ? digestOf(new TextEncoder().encode(asset.content)).pipe(
                  Effect.map((digest) => ({ name: asset.name, state: asset.state, digest })),
                )
              : Effect.succeed({ name: asset.name, state: asset.state, digest: null }),
          { concurrency: 1 },
        )

        yield* insertRelease(tag, { prerelease: false, assets: stored })
      })

      const answerEveryRequestWith = Effect.fn("FakeGitHub.answerEveryRequestWith")((status: number) =>
        Ref.update(state, (current) => ({ ...current, everyRequestStatus: Option.some(status) })),
      )

      const storeNextReleaseThenAnswer = Effect.fn("FakeGitHub.storeNextReleaseThenAnswer")((status: number) =>
        Ref.update(state, (current) => ({ ...current, nextCreateStatus: Option.some(status) })),
      )

      const storeNextAssetThenAnswer = Effect.fn("FakeGitHub.storeNextAssetThenAnswer")(
        (assetState: AssetState, status: number) =>
          Ref.update(state, (current) => ({ ...current, nextUpload: Option.some({ state: assetState, status }) })),
      )

      const fake = FakeGitHub.of({
        requests: Ref.get(state).pipe(Effect.map((current) => current.requests)),
        seedRelease,
        answerEveryRequestWith,
        storeNextReleaseThenAnswer,
        storeNextAssetThenAnswer,
      })

      const configuration = ConfigProvider.layer(
        ConfigProvider.fromUnknown({
          EFFTUI_GITHUB_TOKEN: Option.getOrUndefined(maybeToken),
          GITHUB_REPOSITORY: fakeRepository,
          GITHUB_API_URL: baseUrl,
        }),
      )

      return Layer.mergeAll(
        Layer.succeed(FakeGitHub, fake),
        gitHubLayer.pipe(Layer.provide(configuration)),
        HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true, middleware: record }),
      )
    }),
  ).pipe(Layer.provideMerge([BunHttpServer.layer({ hostname: "127.0.0.1", port: 0 }), BunCrypto.layer]))

export const fakeGitHubLayer = fakeGitHubWithTokenLayer(Option.some(fakeToken))
