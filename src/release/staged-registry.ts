import { Array, Effect, FileSystem, Option, Path, Record, Schema } from "effect"
import { Digest } from "effect/crypto"
import { Base64 } from "effect/encoding"
import { HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http"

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
  )

  const packuments = Record.fromEntries(Array.map(packages, ({ packument }) => [packument.name, packument]))
  const files = Record.fromEntries(Array.map(packages, ({ file, bytes }) => [file, bytes]))

  const respond = Effect.map(HttpServerRequest.HttpServerRequest, (request) => {
    const [requested = ""] = request.url.replaceAll(/%2f/gi, "/").split("?")

    const tarball = Option.flatMap(Option.fromNullishOr(tarballPath.exec(requested)?.[1]), (file) =>
      Record.get(files, file),
    )

    return Option.match(tarball, {
      onSome: (bytes) => HttpServerResponse.uint8Array(bytes, { contentType: "application/octet-stream" }),
      onNone: () =>
        Option.match(Record.get(packuments, requested.slice(1)), {
          onSome: (packument) => HttpServerResponse.jsonUnsafe(packument),
          onNone: () => notFound,
        }),
    })
  })

  yield* HttpServer.serveEffect(respond).pipe(Effect.provideService(HttpServer.HttpServer, server))

  return `${url}/`
})
