import * as Array from "effect/Array"
import * as Console from "effect/Console"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import * as Argument from "effect/cli/Argument"
import * as Command from "effect/cli/Command"
import * as Flag from "effect/cli/Flag"
import * as FetchHttpClient from "effect/http/FetchHttpClient"

import { BunCrypto, BunServices } from "@effect/platform-bun"

import * as Release from "./Release.ts"
import { gitLayer } from "./git/Git.ts"
import { gitHubLayer } from "./github/GitHub.ts"
import { Version } from "./model.ts"

/** Release over the checkout in the working directory, with the production Git, GitHub, HTTP and Bun services. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const path = yield* Path.Path
    const root = path.resolve(".")

    return Release.releaseLayer(root).pipe(Layer.provide([gitLayer(root), gitHubLayer, FetchHttpClient.layer]))
  }),
).pipe(Layer.provideMerge([BunServices.layer, BunCrypto.layer]))

const tag = Flag.String("tag").pipe(
  Flag.withDescription("The pushed release tag, v<version>; checked against package.json"),
  Flag.optional,
)

const versionCommand = Command.make(
  "version",
  {
    version: Argument.String("version").pipe(
      Argument.withDescription("The new version, x.y.z or x.y.z-pre"),
      Argument.withSchema(Version),
    ),
    push: Flag.Boolean("push").pipe(
      Flag.withDescription("Push main and the tag to origin, which starts the release workflow"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(function* (input) {
    const release = yield* Release.Release

    yield* release.version(input)
  }),
).pipe(Command.withDescription("Set the package.json version on main, commit it and tag it"))

const buildCommand = Command.make(
  "build",
  { tag },
  Effect.fn(function* (input) {
    const release = yield* Release.Release
    const staged = yield* release.build(input)

    yield* Console.log(`Staged ${staged.platformTarball}, ${staged.launcherTarball} and ${staged.archive}`)
  }),
).pipe(Command.withDescription("Compile efftui for this machine and stage its npm packages and archive"))

const checkCommand = Command.make(
  "check",
  { tag },
  Effect.fn(function* (input) {
    const release = yield* Release.Release

    yield* release.check(input)
    yield* Console.log("Checks passed: gate and perf:cpu")
  }),
).pipe(
  Command.withDescription(
    "Run gate (typecheck, lint, fmt:check, test and fence) and perf:cpu in order, with a temporary HOME, stopping at the first failure",
  ),
)

const smokeCommand = Command.make(
  "smoke",
  { tag },
  Effect.fn(function* (input) {
    const release = yield* Release.Release

    yield* release.smoke(input)
    yield* Console.log(
      "Smoke passed: global npm and Bun installs from the staged registry picked this machine's package, ran efftui --version and efftui doctor without Bun, started the TUI in a terminal, quit it and stopped its session",
    )
  }),
).pipe(
  Command.withDescription(
    "Install the staged packages globally with npm and Bun as users do, then run efftui and its TUI from each install",
  ),
)

const publishCommand = Command.make(
  "publish",
  {
    tag,
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDescription("Check every package with npm publish --dry-run"),
      Flag.withDefault(false),
    ),
  },
  Effect.fn(function* (input) {
    const release = yield* Release.Release
    const outcomes = yield* release.publish(input)

    yield* Effect.forEach(
      outcomes,
      (outcome) =>
        Console.log(
          Release.PublishOutcome.$match(outcome, {
            Published: (published) => `Published ${published.name}`,
            AlreadyPublished: (published) => `Already published ${published.name}`,
            DryRun: (checked) =>
              checked.alreadyPublished
                ? `Checked ${checked.name} (dry run; npm already has this version)`
                : `Checked ${checked.name} (dry run)`,
          }),
        ),
      { concurrency: 1 },
    )
  }),
).pipe(Command.withDescription("Publish every staged platform package, then the launcher package, to npm"))

const githubCommand = Command.make(
  "github",
  { tag: Flag.String("tag").pipe(Flag.withDescription("The pushed release tag, v<version>")) },
  Effect.fn(function* (input) {
    const release = yield* Release.Release
    const published = yield* release.github(input)

    yield* Console.log(
      `Released ${published.release.url} with ${Function.pipe(
        published.assets,
        Array.map((asset) => asset.name),
        Array.join(", "),
      )}`,
    )
  }),
).pipe(Command.withDescription("Create the GitHub release and upload the archives and SHA256SUMS"))

export const release = Command.make("release").pipe(
  Command.withDescription("Version, build, check, smoke-test and publish efftui"),
  Command.withSubcommands([versionCommand, buildCommand, checkCommand, smokeCommand, publishCommand, githubCommand]),
)
