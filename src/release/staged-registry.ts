import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import * as String from "effect/String"
import * as Digest from "effect/crypto/Digest"
import * as Base64 from "effect/encoding/Base64"
import * as HttpServer from "effect/http/HttpServer"
import * as HttpServerRequest from "effect/http/HttpServerRequest"
import * as HttpServerResponse from "effect/http/HttpServerResponse"

import { BunHttpServer } from "@effect/platform-bun"

import { packedManifest } from "./npm.ts"

const Manifest = Schema.fromJsonString(
  Schema.StructWithRest(Schema.Struct({ name: Schema.String, version: Schema.String }), [
    Schema.Record(Schema.String, Schema.Json),
  ]),
)

const decodeManifest = Schema.decodeEffect(Manifest)

const notFound = HttpServerResponse.jsonUnsafe({ error: "Not found" }, { status: 404 })

const tarballPath = /^\/-\/([^/]+)$/

/**
 * Serves `tarballs` as an npm registry on 127.0.0.1 until the scope closes, and returns its URL with a trailing slash.
 * Each package's packument holds its one version under `distTag`, with the manifest packed in its tarball; every
 * other request is not found.
 */
export const serveStaged = Effect.fn("Release.serveStaged")(function* (
  tarballs: ReadonlyArray<string>,
  distTag: string,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const crypto = yield* Digest.Digest
  const server = yield* BunHttpServer.make({ hostname: "127.0.0.1", port: 0 })
  const url = HttpServer.formatAddress(server.address)

  const packages = yield* Effect.forEach(
    tarballs,
    Effect.fnUntraced(function* (tarball) {
      const manifest = yield* packedManifest(tarball).pipe(Effect.flatMap(decodeManifest))
      const bytes = yield* fs.readFile(tarball)
      const digest = yield* crypto.digest(Digest.sha512, bytes)
      const file = path.basename(tarball)

      const packument = {
        name: manifest.name,
        "dist-tags": { [distTag]: manifest.version },
        versions: {
          [manifest.version]: {
            ...manifest,
            dist: { tarball: `${url}/-/${file}`, integrity: `sha512-${Base64.encode(digest)}` },
          },
        },
      }

      return { file, bytes, packument }
    }),
    { concurrency: 1 },
  )

  const packuments = Record.fromIterableWith(packages, (served) => [served.packument.name, served.packument])
  const files = Record.fromIterableWith(packages, (served) => [served.file, served.bytes])

  const respond = Effect.map(HttpServerRequest.HttpServerRequest, (request) => {
    const [requested] = Function.pipe(request.url, String.replaceAll(/%2f/gi, "/"), String.split("?"))

    const maybeTarball = Option.flatMap(Option.fromNullishOr(tarballPath.exec(requested)?.[1]), (file) =>
      Record.get(files, file),
    )

    return Option.match(maybeTarball, {
      onSome: (bytes) => HttpServerResponse.uint8Array(bytes, { contentType: "application/octet-stream" }),
      onNone: () =>
        Function.pipe(
          packuments,
          Record.get(requested.slice(1)),
          Option.match({
            onSome: (packument) => HttpServerResponse.jsonUnsafe(packument),
            onNone: () => notFound,
          }),
        ),
    })
  })

  yield* HttpServer.serveEffect(respond).pipe(Effect.provideService(HttpServer.HttpServer, server))

  return `${url}/`
})
