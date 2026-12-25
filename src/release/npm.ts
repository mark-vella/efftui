import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"
import * as String from "effect/String"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientResponse from "effect/http/HttpClientResponse"
import * as ChildProcess from "effect/process/ChildProcess"

import { CommandFailed, RegistryUnavailable } from "./error.ts"
import type { Version } from "./model.ts"
import { runForStdout } from "./process.ts"

/** The registry npm publishes to and installs from, with a trailing slash. */
export const registry = Config.String("EFFTUI_NPM_REGISTRY").pipe(
  Config.withDefault("https://registry.npmjs.org/"),
  Config.map(String.replace(/\/*$/, "/")),
)

const provenance = Config.Boolean("EFFTUI_NPM_PROVENANCE").pipe(Config.withDefault(true))

const PackFile = Schema.Struct({ path: Schema.String, mode: Schema.Int })

const PackOutput = Schema.fromJsonString(
  Schema.Tuple([Schema.Struct({ filename: Schema.String, files: Schema.Array(PackFile) })]),
)

const decodePackOutput = Schema.decodeEffect(PackOutput)

export const pack = Effect.fn("npm.pack")(function* (directory: string, destination: string) {
  const stdout = yield* runForStdout(
    ChildProcess.make("npm", ["pack", "--json", "--pack-destination", destination], {
      cwd: directory,
      forceKillAfter: "5 seconds",
    }),
    "npm pack",
  )

  const [packed] = yield* decodePackOutput(stdout).pipe(
    Effect.mapError((cause) =>
      CommandFailed.make({ command: "npm pack", detail: `unreadable --json output: ${cause.message}`, cause }),
    ),
  )

  return packed
})

/** The text of the package.json packed in `tarball`. */
export const packedManifest = (tarball: string) =>
  runForStdout(
    ChildProcess.make("tar", ["-xzOf", tarball, "package/package.json"], { forceKillAfter: "5 seconds" }),
    "tar",
  )

export const isPublished = Effect.fn("npm.isPublished")(function* (name: string, version: Version) {
  const client = yield* HttpClient.HttpClient
  const base = yield* registry

  const response = yield* client
    .get(`${base}${String.replace(name, "/", "%2f")}/${version}`)
    .pipe(Effect.mapError((cause) => RegistryUnavailable.make({ packageName: name, cause })))

  return yield* HttpClientResponse.matchStatus(response, {
    200: () => Effect.succeed(true),
    404: () => Effect.succeed(false),
    orElse: (unexpected) =>
      Effect.fail(
        RegistryUnavailable.make({ packageName: name, status: unexpected.status, cause: `HTTP ${unexpected.status}` }),
      ),
  })
})

const alreadyPublished = /previously published|cannot publish over|version already exists/i

/**
 * Publishes `tarball` under `distTag`. Returns false instead of failing when the registry already holds this version,
 * so a publish whose response was lost converges on a rerun.
 */
export const publishTarball = Effect.fn("npm.publish")(function* (input: {
  readonly tarball: string
  readonly cwd: string
  readonly distTag: string
  readonly dryRun: boolean
}) {
  const base = yield* registry
  const withProvenance = yield* provenance

  const args = [
    "publish",
    input.tarball,
    "--access",
    "public",
    "--tag",
    input.distTag,
    "--registry",
    base,
    ...(withProvenance ? ["--provenance"] : []),
    ...(input.dryRun ? ["--dry-run"] : []),
  ]

  return yield* runForStdout(
    ChildProcess.make("npm", args, { cwd: input.cwd, forceKillAfter: "30 seconds" }),
    "npm publish",
  ).pipe(
    Effect.as(true),
    Effect.catchIf(
      (error) => alreadyPublished.test(error.detail),
      () => Effect.succeed(false),
    ),
  )
})
