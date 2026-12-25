import * as Array from "effect/Array"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import * as HttpRouter from "effect/http/HttpRouter"
import * as HttpServer from "effect/http/HttpServer"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"

import { BunHttpServer } from "@effect/platform-bun"

export const fakeNpmToken = "npm_fake_0123456789abcdef"

export type RecordedPut = { readonly name: string; readonly version: string; readonly distTags: ReadonlyArray<string> }

type Published = { readonly name: string; readonly version: string; readonly deprecated?: string | undefined }

type State = {
  readonly published: ReadonlyArray<Published>
  readonly puts: ReadonlyArray<RecordedPut>
  readonly requests: ReadonlyArray<string>
  readonly failingPut: Option.Option<number>
}

const PublishBody = Schema.Struct({
  name: Schema.String,
  "dist-tags": Schema.Record(Schema.String, Schema.String),
  versions: Schema.Record(Schema.String, Schema.Struct({ name: Schema.String, version: Schema.String })),
})

const notFound = HttpServerResponse.jsonUnsafe({ error: "Not found" }, { status: 404 })

const packageName = Effect.map(HttpRouter.params, (params) => decodeURIComponent(params["name"] ?? ""))

/**
 * A local npm registry serving the three endpoints `npm publish` and the release's published-version check call: the
 * packument (`GET /<name>`), one version (`GET /<name>/<version>`) and publish (`PUT /<name>`). Every other package
 * is not found. It records every publish, can be told to reject one, and can deprecate a version. Its layer points
 * `EFFTUI_NPM_REGISTRY` at it and turns provenance off, which needs a CI identity.
 */
export class FakeNpmRegistry extends Context.Service<
  FakeNpmRegistry,
  {
    readonly url: string
    readonly puts: Effect.Effect<ReadonlyArray<RecordedPut>>
    /** Every request as `<method> <path>`, in arrival order. */
    readonly requests: Effect.Effect<ReadonlyArray<string>>
    /** Rejects the `count`-th publish request, counting from 1 over the registry's lifetime. */
    readonly rejectPut: (count: number) => Effect.Effect<void>
    /** Marks a published version deprecated, as `npm deprecate` does. */
    readonly deprecate: (name: string, version: string) => Effect.Effect<void>
    /** An `.npmrc` that sends `fakeNpmToken` to this registry. */
    readonly npmrc: string
  }
>()("@markvella/efftui/release/testing/fake-npm-registry/FakeNpmRegistry") {}

export const fakeNpmRegistryLayer = Layer.unwrap(
  Effect.gen(function* () {
    const url = yield* HttpServer.addressFormattedWith((address) => Effect.succeed(`${address}/`))

    const state = yield* Ref.make<State>({
      published: [],
      puts: [],
      requests: [],
      failingPut: Option.none(),
    })

    const versionsOf = (name: string) =>
      Ref.get(state).pipe(
        Effect.map((current) => Array.filter(current.published, (published) => published.name === name)),
      )

    const packument = Effect.gen(function* () {
      const name = yield* packageName
      const versions = yield* versionsOf(name)

      return Array.match(versions, {
        onEmpty: () => notFound,
        onNonEmpty: (found) =>
          HttpServerResponse.jsonUnsafe({
            name,
            "dist-tags": { latest: Array.lastNonEmpty(found).version },
            versions: Record.fromIterableWith(found, (published) => [published.version, published]),
          }),
      })
    })

    const version = Effect.gen(function* () {
      const name = yield* packageName
      const { version: requestedVersion = "" } = yield* HttpRouter.params
      const versions = yield* versionsOf(name)

      return Function.pipe(
        versions,
        Array.findFirst((published) => published.version === requestedVersion),
        Option.match({ onNone: () => notFound, onSome: (published) => HttpServerResponse.jsonUnsafe(published) }),
      )
    })

    const publish = Effect.gen(function* () {
      const body = yield* HttpServerRequest.schemaBodyJson(PublishBody)
      const versions = Record.keys(body.versions)

      const put: RecordedPut = {
        name: body.name,
        version: Array.join(versions, ","),
        distTags: Record.keys(body["dist-tags"]),
      }

      const rejected = yield* Ref.modify(state, (current): [boolean, State] => [
        Option.contains(current.failingPut, current.puts.length + 1),
        { ...current, puts: [...current.puts, put] },
      ])

      if (rejected) {
        return HttpServerResponse.jsonUnsafe({ error: "rejected by the fake" }, { status: 400 })
      }

      const existing = yield* versionsOf(body.name)

      if (Array.some(existing, (published) => Array.contains(versions, published.version))) {
        return HttpServerResponse.jsonUnsafe(
          { error: "You cannot publish over the previously published versions" },
          { status: 403 },
        )
      }

      yield* Ref.update(state, (current) => ({
        ...current,
        published: [
          ...current.published,
          ...Array.map(versions, (published) => ({ name: body.name, version: published })),
        ],
      }))

      return HttpServerResponse.jsonUnsafe({ ok: true }, { status: 201 })
    })

    const routes = HttpRouter.addAll([
      HttpRouter.route("GET", "/:name", packument),
      HttpRouter.route("GET", "/:name/:version", version),
      HttpRouter.route("PUT", "/:name", publish),
    ])

    const record = Effect.fnUntraced(function* <E, R>(app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) {
      const request = yield* HttpServerRequest.HttpServerRequest

      yield* Ref.update(state, (current) => ({
        ...current,
        requests: [...current.requests, `${request.method} ${request.url}`],
      }))

      return yield* app
    })

    const rejectPut = Effect.fn("FakeNpmRegistry.rejectPut")((count: number) =>
      Ref.update(state, (current) => ({ ...current, failingPut: Option.some(count) })),
    )

    const deprecate = Effect.fn("FakeNpmRegistry.deprecate")((name: string, deprecatedVersion: string) =>
      Ref.update(state, (current) => ({
        ...current,
        published: Array.map(current.published, (published) =>
          published.name === name && published.version === deprecatedVersion
            ? { ...published, deprecated: "deprecated by the fake" }
            : published,
        ),
      })),
    )

    const host = url.replace(/^https?:/, "")

    const fake = FakeNpmRegistry.of({
      url,
      puts: Ref.get(state).pipe(Effect.map((current) => current.puts)),
      requests: Ref.get(state).pipe(Effect.map((current) => current.requests)),
      rejectPut,
      deprecate,
      npmrc: `registry=${url}\n@markvella:registry=${url}\n${host}:_authToken=${fakeNpmToken}\n`,
    })

    return Layer.mergeAll(
      Layer.succeed(FakeNpmRegistry, fake),
      HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true, middleware: record }),
      ConfigProvider.layerAdd(
        ConfigProvider.fromUnknown({ EFFTUI_NPM_REGISTRY: url, EFFTUI_NPM_PROVENANCE: "false" }),
        { asPrimary: true },
      ),
    )
  }),
).pipe(Layer.provideMerge(BunHttpServer.layer({ hostname: "127.0.0.1", port: 0 })))
