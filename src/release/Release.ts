import * as Array from "effect/Array"
import type * as Config from "effect/Config"
import * as Console from "effect/Console"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Path from "effect/Path"
import type * as PlatformError from "effect/PlatformError"
import * as Random from "effect/Random"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as String from "effect/String"
import * as Digest from "effect/crypto/Digest"
import * as HttpClient from "effect/http/HttpClient"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { compileCommand } from "./compile.ts"
import { sha256 } from "./digest.ts"
import {
  CheckFailed,
  CommandFailed,
  DirtyWorktree,
  InvalidPackageJson,
  NotOnMain,
  SmokeFailed,
  StagedFileMissing,
  TagExists,
  TagNotCreated,
  TarballMismatch,
  VersionUnchanged,
} from "./error.ts"
import type {
  InvalidTag,
  LauncherNotSelfContained,
  NoticeInventoryMismatch,
  RegistryUnavailable,
  StagedContentMismatch,
  TagMismatch,
  UnsupportedHost,
} from "./error.ts"
import { freePort } from "./free-port.ts"
import { BranchName, Git, TagName } from "./git/Git.ts"
import type { CommandFailed as GitCommandFailed } from "./git/error.ts"
import { GitHub } from "./github/GitHub.ts"
import type { AssetOutcome, GitHubRelease } from "./github/GitHub.ts"
import type { AssetConflict, RequestFailed } from "./github/error.ts"
import { archiveName, layoutOf } from "./layout.ts"
import { distTag, parseRootPackage, readRootPackage, releaseOf, releaseTag } from "./model.ts"
import type { Version } from "./model.ts"
import { adaptations, inventory } from "./notices/inventory.ts"
import { notices } from "./notices/notices.ts"
import { isPublished, packedManifest, publishTarball } from "./npm.ts"
import { output, run, tail } from "./process.ts"
import type { Output } from "./process.ts"
import { currentHost, stage } from "./stage.ts"
import type { StagedTarget } from "./stage.ts"
import { serveStaged } from "./staged-registry.ts"
import { platformPackageName, targets } from "./targets.ts"
import { spawnInTerminal } from "./terminal.ts"

export type PublishOutcome = Data.TaggedEnum<{
  Published: { readonly name: string }
  AlreadyPublished: { readonly name: string }
  DryRun: { readonly name: string; readonly alreadyPublished: boolean }
}>

export const PublishOutcome = Data.taggedEnum<PublishOutcome>()

export type PublishedRelease = { readonly release: GitHubRelease; readonly assets: ReadonlyArray<AssetOutcome> }

const main = BranchName.make("main")

const topLevelVersion = /^( {2}"version": )"[^"]*"/m

const NodeRuntime = Schema.fromJsonString(
  Schema.Struct({ execPath: Schema.String, bun: Schema.optional(Schema.String) }),
)

const decodeNodeRuntime = Schema.decodeEffect(NodeRuntime)

const EmbeddedManifest = Schema.fromJsonString(Schema.Struct({ name: Schema.String, version: Schema.String }))

const decodeEmbeddedManifest = Schema.decodeEffect(EmbeddedManifest)

const SmokeConfig = Schema.fromJsonString(Schema.Struct({ server: Schema.Struct({ port: Schema.Int }) }))

const encodeSmokeConfig = Schema.encodeEffect(SmokeConfig)

const nodeOnPath = Effect.gen(function* () {
  const printed = yield* run(
    ChildProcess.make("node", ["-p", "JSON.stringify({ execPath: process.execPath, bun: process.versions.bun })"], {
      forceKillAfter: "5 seconds",
    }),
    "node",
  )

  const runtime = yield* decodeNodeRuntime(printed).pipe(
    Effect.mapError((error) => SmokeFailed.make({ step: "node", detail: error.message })),
  )

  if (runtime.bun !== undefined) {
    return yield* SmokeFailed.make({ step: "node", detail: "the node on PATH is Bun; put Node on PATH" })
  }

  return runtime.execPath
}).pipe(Effect.withSpan("Release.smoke node"))

const checks = ["gate", "perf:cpu"] as const

const platformDirectory = /(?:^|\/)@markvella\/efftui-([^/]+)$/

const processBound = Duration.seconds(30)

const settleBound = Duration.seconds(5)

const decodeStopped = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.TaggedStruct("Stopped", {})))

const portCandidate = Random.nextIntBetween(20_000, 32_000)

const report = (result: Output) => `exited with ${result.exitCode}\n${tail(`${result.stdout}\n${result.stderr}`)}`

const capabilities = [
  ChildProcessSpawner.ChildProcessSpawner,
  FileSystem.FileSystem,
  Path.Path,
  HttpClient.HttpClient,
  Digest.Digest,
] as const

type Capabilities = Context.Service.Identifier<(typeof capabilities)[number]>

const step = (name: string, command: ChildProcess.Command, check: (result: Output) => boolean) =>
  output(command).pipe(
    Effect.mapError((cause) => SmokeFailed.make({ step: name, detail: cause.message })),
    Effect.filterOrFail(check, (result) => SmokeFailed.make({ step: name, detail: report(result) })),
    Effect.withSpan(`Release.smoke ${name}`),
  )

const exitsZero = (result: Output) => result.exitCode === 0

const make = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const git = yield* Git
  const github = yield* GitHub

  const services = yield* Effect.context<Capabilities>().pipe(Effect.map(Context.pick(...capabilities)))

  const layout = yield* layoutOf(root)

  const version = Effect.fn("Release.version")(function* (input: {
    readonly version: Version
    readonly push: boolean
  }) {
    const pkg = yield* readRootPackage(layout.packageJson)
    const status = yield* git.status

    if (!status.clean) {
      return yield* DirtyWorktree.make({})
    }

    if (!Option.contains(status.branch, main)) {
      return yield* NotOnMain.make({ branch: Option.getOrElse(status.branch, () => "a detached HEAD") })
    }

    const tag = TagName.make(releaseTag(input.version))
    const message = `chore(release): ${tag}`
    const head = yield* git.headCommit
    const tagged = yield* git.tagCommit(tag)
    const bumped = pkg.version === input.version
    const done = bumped && Option.contains(tagged, head)

    const releaseCommitAtHead = Effect.gen(function* () {
      const subject = yield* git.headSubject

      if (subject !== message) {
        return yield* VersionUnchanged.make({ version: input.version })
      }

      return head
    })

    const commitBump = Effect.gen(function* () {
      const text = yield* fs.readFileString(layout.packageJson)
      const next = text.replace(topLevelVersion, `$1"${input.version}"`)

      const written = yield* parseRootPackage({ text: next, file: layout.packageJson })

      if (written.version !== input.version) {
        return yield* InvalidPackageJson.make({
          file: layout.packageJson,
          issue: 'no top-level "version" line to update',
        })
      }

      const undoBump = fs.writeFileString(layout.packageJson, text).pipe(
        Effect.andThen(git.unstageFile("package.json")),
        Effect.catch((error) =>
          Console.error(
            `The commit failed and the package.json bump could not be undone (${error.message}); check git status before running release version again.`,
          ),
        ),
      )

      yield* fs.writeFileString(layout.packageJson, next)

      return yield* git.commitFile({ file: "package.json", message }).pipe(Effect.tapError(() => undoBump))
    }).pipe(Effect.withSpan("Release.commitBump"))

    if (!done) {
      if (Option.isSome(tagged)) {
        return yield* TagExists.make({ tag })
      }

      const commit = bumped ? yield* releaseCommitAtHead : yield* commitBump

      yield* git
        .createTag({ tag, message: tag })
        .pipe(Effect.mapError((cause) => TagNotCreated.make({ tag, commit, cause })))
      yield* Console.log(
        bumped ? `Tagged the existing release commit ${commit} as ${tag}.` : `Committed ${message} and tagged ${tag}.`,
      )
    }

    if (!input.push) {
      return yield* Console.log(
        `Push to publish: git push --atomic --no-follow-tags origin refs/heads/${main}:refs/heads/${main} refs/tags/${tag}:refs/tags/${tag}`,
      )
    }

    yield* git.push({ branch: main, tag })
    yield* Console.log(`Pushed ${main} and ${tag} to origin.`)
  }, Effect.provideContext(services))

  const build = Effect.fn("Release.build")(function* (input: { readonly tag: Option.Option<string> }) {
    const pkg = yield* readRootPackage(layout.packageJson)

    yield* releaseOf({ pkg, tag: input.tag })

    const target = yield* currentHost
    const binary = layout.binary(target)

    yield* fs.remove(layout.binaryDirectory(target), { recursive: true, force: true })

    yield* run(
      compileCommand({
        cwd: layout.root,
        entry: layout.entry,
        target,
        outfile: binary,
        metafile: layout.metafile(target),
      }),
      "bun build --compile",
    )

    const thirdPartyNotices = yield* notices({
      root: layout.root,
      metafile: layout.metafile(target),
      target,
      inventory,
      adaptations,
      texts: layout.noticeTexts,
    })

    return yield* stage({ layout, pkg, target, binary, notices: thirdPartyNotices })
  }, Effect.provideContext(services))

  const isolatedIn = (home: string) => ({
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_STATE_HOME: path.join(home, ".local", "state"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
  })

  const check = Effect.fn("Release.check")(
    function* (input: { readonly tag: Option.Option<string> }) {
      const pkg = yield* readRootPackage(layout.packageJson)

      yield* releaseOf({ pkg, tag: input.tag })

      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "efftui-check-" })

      yield* Effect.forEach(
        checks,
        (script) =>
          spawner
            .spawn(
              ChildProcess.make(process.execPath, ["run", script], {
                cwd: layout.root,
                env: isolatedIn(home),
                extendEnv: true,
                stdin: "ignore",
                stdout: "inherit",
                stderr: "inherit",
                forceKillAfter: "10 seconds",
              }),
            )
            .pipe(
              Effect.flatMap((handle) => handle.exitCode),
              Effect.mapError((cause) =>
                CommandFailed.make({ command: `bun run ${script}`, detail: cause.message, cause }),
              ),
              Effect.filterOrFail(
                (exitCode) => exitCode === 0,
                (exitCode) => CheckFailed.make({ check: script, exitCode }),
              ),
              Effect.scoped,
              Effect.withSpan(`Release.check ${script}`),
            ),
        { concurrency: 1, discard: true },
      )
    },
    Effect.scoped,
    Effect.provideContext(services),
  )

  const smoke = Effect.fn("Release.smoke")(
    function* (input: { readonly tag: Option.Option<string> }) {
      const pkg = yield* readRootPackage(layout.packageJson)
      const release = yield* releaseOf({ pkg, tag: input.tag })
      const host = yield* currentHost
      const channelTag = distTag(release.channel)

      const required = [
        { name: platformPackageName(host), file: layout.platformTarball(host, release.version) },
        { name: pkg.name, file: layout.launcherTarball(release.version) },
      ]

      const missing = yield* Effect.filter(required, (tarball) =>
        Effect.map(fs.exists(tarball.file), (found) => !found),
      )

      if (Array.isReadonlyArrayNonEmpty(missing)) {
        return yield* StagedFileMissing.make({ names: Array.map(missing, (tarball) => tarball.name) })
      }

      const otherTargets = yield* Effect.filter(
        Array.filterMap(targets, (target) =>
          target.id === host.id ? Result.failVoid : Result.succeed(layout.platformTarball(target, release.version)),
        ),
        (file) => fs.exists(file),
      )

      const node = yield* nodeOnPath
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "efftui-smoke-" })
      const bin = path.join(directory, "path")
      const project = path.join(directory, "project")
      const isolated = isolatedIn(path.join(directory, "home"))
      const config = path.join(isolated.XDG_CONFIG_HOME, "efftui", "config.json")

      yield* Effect.forEach(
        [bin, project, path.dirname(config)],
        (created) => fs.makeDirectory(created, { recursive: true }),
        { concurrency: 1 },
      )
      yield* fs.symlink(node, path.join(bin, "node"))

      const registryUrl = yield* serveStaged(
        [...Array.map(required, (tarball) => tarball.file), ...otherTargets],
        channelTag,
      ).pipe(Effect.mapError((cause) => SmokeFailed.make({ step: "registry", detail: cause.message })))

      const spec = `${pkg.name}@${channelTag}`

      const installs = [
        {
          manager: "npm",
          root: path.join(directory, "npm"),
          install: (installRoot: string) =>
            ChildProcess.make(
              "npm",
              [
                "install",
                "--global",
                "--prefix",
                installRoot,
                "--registry",
                registryUrl,
                "--no-audit",
                "--no-fund",
                "--no-update-notifier",
                spec,
              ],
              { cwd: project, env: isolated, extendEnv: true, forceKillAfter: "5 seconds" },
            ),
        },
        {
          manager: "bun",
          root: path.join(directory, "bun"),
          install: (installRoot: string) =>
            ChildProcess.make(process.execPath, ["add", "--global", "--registry", registryUrl, spec], {
              cwd: project,
              env: {
                ...isolated,
                BUN_INSTALL: installRoot,
                BUN_INSTALL_CACHE_DIR: path.join(isolated.XDG_CACHE_HOME, "bun"),
              },
              extendEnv: true,
              forceKillAfter: "5 seconds",
            }),
        },
      ]

      const installedPlatforms = (installRoot: string) =>
        fs
          .readDirectory(installRoot, { recursive: true })
          .pipe(
            Effect.map((entries) =>
              Array.sort(
                Array.dedupe(
                  Array.getSomes(
                    Array.map(entries, (entry) => Option.fromNullishOr(platformDirectory.exec(entry)?.[1])),
                  ),
                ),
                Order.String,
              ),
            ),
          )

      const terminalEnv = { ...isolated, PATH: bin, TERM: "xterm-256color" }

      const stopSession = (efftui: string) =>
        ChildProcess.make(efftui, ["session", "stop"], {
          cwd: project,
          env: terminalEnv,
          extendEnv: false,
          forceKillAfter: "5 seconds",
        })

      const tui = Effect.fnUntraced(
        function* (manager: string, efftui: string) {
          const name = `tui (${manager})`
          const failed = (detail: string) => SmokeFailed.make({ step: name, detail })
          const port = yield* freePort(portCandidate).pipe(Effect.mapError((cause) => failed(cause.message)))
          const listening = `Server listening on port ${port}`

          const settings = yield* encodeSmokeConfig({ server: { port } }).pipe(Effect.orDie)

          yield* fs.writeFileString(config, settings)

          const quit = Effect.gen(function* () {
            const terminal = yield* spawnInTerminal([efftui], { cwd: project, env: terminalEnv }).pipe(
              Effect.mapError((cause) => failed(cause.message)),
            )

            const shown = terminal.output.pipe(Effect.map(tail))

            const exitedEarly = yield* Effect.raceFirst(
              terminal.printed(listening).pipe(Effect.as(Option.none<number>())),
              terminal.exitCode.pipe(Effect.asSome),
            ).pipe(
              Effect.timeoutOrElse({
                duration: processBound,
                orElse: () =>
                  Effect.flatMap(shown, (printed) =>
                    Effect.fail(failed(`did not show ${listening} within 30 seconds\n${printed}`)),
                  ),
              }),
            )

            if (Option.isSome(exitedEarly)) {
              yield* terminal.closed.pipe(Effect.timeoutOption(settleBound))

              const printed = yield* shown

              return yield* failed(`exited with ${exitedEarly.value} before it rendered\n${printed}`)
            }

            yield* terminal.write("q")

            const exitCode = yield* terminal.exitCode.pipe(
              Effect.timeoutOrElse({
                duration: processBound,
                orElse: () =>
                  Effect.flatMap(shown, (printed) =>
                    Effect.fail(failed(`did not exit within 30 seconds of q\n${printed}`)),
                  ),
              }),
            )

            const collecting = yield* terminal.printed("still collecting at").pipe(Effect.timeoutOption(settleBound))

            if (exitCode !== 0 || Option.isNone(collecting)) {
              const printed = yield* shown

              return yield* failed(`exited with ${exitCode} after q\n${printed}`)
            }
          })

          yield* Effect.scoped(quit)

          yield* step(
            `session stop (${manager})`,
            stopSession(efftui),
            (result) => exitsZero(result) && Option.isSome(decodeStopped(result.stdout)),
          )
        },
        (effect, manager, efftui) =>
          effect.pipe(
            Effect.onError(() => output(stopSession(efftui)).pipe(Effect.timeoutOption(processBound), Effect.ignore)),
            Effect.withSpan(`Release.smoke tui (${manager})`),
          ),
      )

      yield* Effect.forEach(
        installs,
        Effect.fnUntraced(function* (installation) {
          const { manager, install } = installation

          yield* step(`install (${manager})`, install(installation.root), exitsZero)

          const platforms = yield* installedPlatforms(installation.root).pipe(
            Effect.mapError((cause) => SmokeFailed.make({ step: `platform (${manager})`, detail: cause.message })),
          )

          if (platforms.length !== 1 || platforms[0] !== host.id) {
            return yield* SmokeFailed.make({
              step: `platform (${manager})`,
              detail: `installed ${Array.match(platforms, {
                onEmpty: () => "no platform package",
                onNonEmpty: (installed) =>
                  Array.join(
                    Array.map(installed, (id) => `${pkg.name}-${id}`),
                    ", ",
                  ),
              })}, expected only ${platformPackageName(host)}`,
            })
          }

          const efftui = path.join(installation.root, "bin", "efftui")

          const installed = (args: ReadonlyArray<string>) =>
            ChildProcess.make(efftui, args, {
              cwd: project,
              env: { ...isolated, PATH: bin },
              extendEnv: false,
              forceKillAfter: "5 seconds",
            })

          yield* step(
            `--version (${manager})`,
            installed(["--version"]),
            (result) => exitsZero(result) && result.stdout === `efftui v${release.version}\n`,
          )

          yield* step(
            `doctor (${manager})`,
            installed(["doctor"]),
            (result) => exitsZero(result) && Array.contains(String.split(result.stdout, "\n"), "renderer: loaded"),
          )

          yield* tui(manager, efftui)
        }),
        { concurrency: 1, discard: true },
      )
    },
    Effect.scoped,
    Effect.provideContext(services),
  )

  const publish = Effect.fn("Release.publish")(function* (input: {
    readonly tag: Option.Option<string>
    readonly dryRun: boolean
  }) {
    const pkg = yield* readRootPackage(layout.packageJson)
    const release = yield* releaseOf({ pkg, tag: input.tag })

    const packages = [
      ...Array.map(targets, (target) => ({
        name: platformPackageName(target),
        tarball: layout.platformTarball(target, release.version),
      })),
      { name: pkg.name, tarball: layout.launcherTarball(release.version) },
    ]

    const missing = yield* Effect.filter(packages, (candidate) =>
      Effect.map(fs.exists(candidate.tarball), (found) => !found),
    )

    if (Array.isReadonlyArrayNonEmpty(missing)) {
      return yield* StagedFileMissing.make({ names: Array.map(missing, (candidate) => candidate.name) })
    }

    yield* Effect.forEach(
      packages,
      Effect.fnUntraced(function* (candidate) {
        const file = path.basename(candidate.tarball)
        const expected = `${candidate.name}@${release.version}`

        const embedded = yield* packedManifest(candidate.tarball)

        const actual = yield* decodeEmbeddedManifest(embedded).pipe(
          Effect.map((manifest) => `${manifest.name}@${manifest.version}`),
          Effect.orElseSucceed(() => "an unreadable package.json"),
        )

        if (actual !== expected) {
          return yield* TarballMismatch.make({ file, expected, actual })
        }
      }),
      { concurrency: 1, discard: true },
    )

    return yield* Effect.forEach(
      packages,
      Effect.fnUntraced(function* (candidate) {
        const alreadyPublished = yield* isPublished(candidate.name, release.version)

        if (alreadyPublished && !input.dryRun) {
          return PublishOutcome.AlreadyPublished({ name: candidate.name })
        }

        const published = yield* publishTarball({
          tarball: candidate.tarball,
          cwd: layout.artifacts,
          distTag: distTag(release.channel),
          dryRun: input.dryRun,
        })

        if (input.dryRun) {
          return PublishOutcome.DryRun({ name: candidate.name, alreadyPublished })
        }

        return published
          ? PublishOutcome.Published({ name: candidate.name })
          : PublishOutcome.AlreadyPublished({ name: candidate.name })
      }),
      { concurrency: 1 },
    )
  }, Effect.provideContext(services))

  const githubRelease = Effect.fn("Release.github")(function* (input: { readonly tag: string }) {
    const pkg = yield* readRootPackage(layout.packageJson)
    const release = yield* releaseOf({ pkg, tag: Option.some(input.tag) })

    const archives = Array.sort(
      Array.map(targets, (target) => ({ name: archiveName(target), path: layout.archive(target) })),
      Order.mapInput(Order.String, (archive: { readonly name: string }) => archive.name),
    )

    const missing = yield* Effect.filter(archives, (archive) => Effect.map(fs.exists(archive.path), (found) => !found))

    if (Array.isReadonlyArrayNonEmpty(missing)) {
      return yield* StagedFileMissing.make({ names: Array.map(missing, (archive) => archive.name) })
    }

    const hashed = yield* Effect.forEach(
      archives,
      (archive) =>
        fs.readFile(archive.path).pipe(
          Effect.flatMap(sha256),
          Effect.map((digest) => ({ ...archive, sha256: digest })),
        ),
      { concurrency: 1 },
    )

    const checksums = Array.join(
      Array.map(hashed, (archive) => `${archive.sha256}  ${archive.name}\n`),
      "",
    )

    yield* fs.writeFileString(layout.checksums, checksums)

    const checksumsDigest = yield* sha256(new TextEncoder().encode(checksums))
    const assets = [...hashed, { name: "SHA256SUMS", path: layout.checksums, sha256: checksumsDigest }]

    const published = yield* github.ensureRelease({
      tag: releaseTag(release.version),
      prerelease: release.channel === "prerelease",
    })

    const outcomes = yield* Effect.forEach(assets, (asset) => github.ensureAsset(published, asset), { concurrency: 1 })

    const result: PublishedRelease = { release: published, assets: outcomes }

    return result
  }, Effect.provideContext(services))

  return Release.of({ version, build, check, smoke, publish, github: githubRelease })
})

/** Cuts, builds, smoke-tests and publishes efftui from the checkout at the root its layer is given. */
export class Release extends Context.Service<
  Release,
  {
    /**
     * Cuts `version` on main: sets package.json's version, commits it and tags it `v<version>`, then pushes main and
     * the tag together when `push` is set. A rejected commit leaves package.json and the index as they were; if that
     * undo fails too, it is reported and the commit's own error is still the one returned. Running it again after the
     * release commit only tags HEAD if the tag is missing, then pushes.
     */
    readonly version: (input: {
      readonly version: Version
      readonly push: boolean
    }) => Effect.Effect<
      void,
      | InvalidPackageJson
      | DirtyWorktree
      | NotOnMain
      | TagExists
      | VersionUnchanged
      | TagNotCreated
      | GitCommandFailed
      | PlatformError.PlatformError
    >
    /**
     * Compiles efftui for this machine's target, checks its third-party graph against the notices inventory, and
     * stages its packages and archive, with the target's `THIRD-PARTY-NOTICES.txt`, under `dist/release`. A `tag` must
     * name the package.json version.
     */
    readonly build: (input: {
      readonly tag: Option.Option<string>
    }) => Effect.Effect<
      StagedTarget,
      | TagMismatch
      | InvalidTag
      | InvalidPackageJson
      | UnsupportedHost
      | CommandFailed
      | NoticeInventoryMismatch
      | LauncherNotSelfContained
      | StagedContentMismatch
      | PlatformError.PlatformError
    >
    /**
     * Runs the checks a release must pass, in order, from the checkout root: `bun run gate`, which runs typecheck, lint,
     * the format check, the tests and the fence and reports all of them, then `perf:cpu`. Each runs with HOME and the
     * XDG directories in one temporary directory and prints to this terminal. It stops at the first check that fails.
     * A `tag` must name the package.json version.
     */
    readonly check: (input: {
      readonly tag: Option.Option<string>
    }) => Effect.Effect<
      void,
      TagMismatch | InvalidTag | InvalidPackageJson | CheckFailed | CommandFailed | PlatformError.PlatformError
    >
    /**
     * Installs efftui the way users do, from a local registry holding this machine's staged platform and launcher
     * packages and every other staged platform package. With npm and then Bun, in a temporary HOME, it installs only
     * `@markvella/efftui@<dist-tag>` globally and checks that the only platform package installed is this machine's.
     * Then, with only Node on PATH, it runs the installed `efftui --version` and `efftui doctor`, starts the TUI in a
     * pseudo-terminal until it shows `Server listening on port <port>`, quits it with `q`, and stops the session it
     * left collecting with `efftui session stop`. A session it started is stopped even when a step fails.
     */
    readonly smoke: (input: {
      readonly tag: Option.Option<string>
    }) => Effect.Effect<
      void,
      | TagMismatch
      | InvalidTag
      | InvalidPackageJson
      | UnsupportedHost
      | StagedFileMissing
      | SmokeFailed
      | CommandFailed
      | PlatformError.PlatformError
    >
    /**
     * Publishes every staged platform package, in name order, then the launcher package. Nothing is published unless
     * every tarball is staged and holds the expected name and version. A package the registry already holds is
     * skipped, so a rerun after a partial publish publishes only what is left, launcher last. A dry run checks every
     * package with `npm publish --dry-run`, and reports a version the registry already holds, even a deprecated one,
     * as `alreadyPublished`.
     */
    readonly publish: (input: {
      readonly tag: Option.Option<string>
      readonly dryRun: boolean
    }) => Effect.Effect<
      ReadonlyArray<PublishOutcome>,
      | TagMismatch
      | InvalidTag
      | InvalidPackageJson
      | StagedFileMissing
      | TarballMismatch
      | RegistryUnavailable
      | CommandFailed
      | Config.ConfigError
      | PlatformError.PlatformError
    >
    /**
     * Publishes the GitHub release for `tag` with every target's archive and their `SHA256SUMS`. A rerun converges:
     * the release and every asset with the same content are left alone.
     */
    readonly github: (input: {
      readonly tag: string
    }) => Effect.Effect<
      PublishedRelease,
      | TagMismatch
      | InvalidTag
      | InvalidPackageJson
      | StagedFileMissing
      | RequestFailed
      | AssetConflict
      | Config.ConfigError
      | PlatformError.PlatformError
    >
  }
>()("@markvella/efftui/release/Release") {}

/** Release over the checkout at `root`. Requires Git, GitHub, HttpClient and the Bun platform services. */
export const releaseLayer = (root: string) => Layer.effect(Release, make(root))
