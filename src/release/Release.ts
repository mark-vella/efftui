import * as Array from "effect/Array"
import type * as Config from "effect/Config"
import * as Console from "effect/Console"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Path from "effect/Path"
import type * as PlatformError from "effect/PlatformError"
import * as Random from "effect/Random"
import * as Schema from "effect/Schema"
import * as String from "effect/String"
import * as Digest from "effect/crypto/Digest"
import * as HttpClient from "effect/http/HttpClient"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { compileCommand } from "./compile.ts"
import { sha256 } from "./digest.ts"
import * as ReleaseError from "./error.ts"
import { freePort } from "./free-port.ts"
import * as Git from "./git/Git.ts"
import type { CommandFailed as GitCommandFailed } from "./git/error.ts"
import * as GitHub from "./github/GitHub.ts"
import type { AssetConflict, RequestFailed } from "./github/error.ts"
import { archiveName, layoutOf } from "./layout.ts"
import * as Model from "./model.ts"
import { adaptations, inventory } from "./notices/inventory.ts"
import { notices } from "./notices/notices.ts"
import * as Npm from "./npm.ts"
import * as Process from "./process.ts"
import * as Stage from "./stage.ts"
import { serveStaged } from "./staged-registry.ts"
import { platformPackageName, targets } from "./targets.ts"
import { spawnInTerminal } from "./terminal.ts"

export type PublishOutcome = Data.TaggedEnum<{
  Published: { readonly name: string }
  AlreadyPublished: { readonly name: string }
  DryRun: { readonly name: string; readonly alreadyPublished: boolean }
}>

export const PublishOutcome = Data.taggedEnum<PublishOutcome>()

export type PublishedRelease = {
  readonly release: GitHub.GitHubRelease
  readonly assets: ReadonlyArray<GitHub.AssetOutcome>
}

const main = Git.BranchName.make("main")

const topLevelVersion = /^( {2}"version": )"[^"]*"/m

const NodeRuntime = Schema.fromJsonString(
  Schema.Struct({ execPath: Schema.String, bun: Schema.String.pipe(Schema.optional) }),
)

const decodeNodeRuntime = Schema.decodeEffect(NodeRuntime)

const EmbeddedManifest = Schema.fromJsonString(Schema.Struct({ name: Schema.String, version: Schema.String }))

const decodeEmbeddedManifest = Schema.decodeEffect(EmbeddedManifest)

const SmokeConfig = Schema.fromJsonString(Schema.Struct({ server: Schema.Struct({ port: Schema.Int }) }))

const encodeSmokeConfig = Schema.encodeEffect(SmokeConfig)

const nodeOnPath = Effect.gen(function* () {
  const printed = yield* Process.runForStdout(
    ChildProcess.make("node", ["-p", "JSON.stringify({ execPath: process.execPath, bun: process.versions.bun })"], {
      forceKillAfter: "5 seconds",
    }),
    "node",
  )

  const runtime = yield* decodeNodeRuntime(printed).pipe(
    Effect.mapError((error) => ReleaseError.SmokeFailed.make({ step: "node", detail: error.message })),
    Effect.filterOrFail(
      (decoded) => decoded.bun === undefined,
      () => ReleaseError.SmokeFailed.make({ step: "node", detail: "the node on PATH is Bun; put Node on PATH" }),
    ),
  )

  return runtime.execPath
}).pipe(Effect.withSpan("Release.smoke node"))

const checks = ["gate", "perf:cpu"] as const

const platformDirectory = /(?:^|\/)@markvella\/efftui-([^/]+)$/

const processBound = Duration.seconds(30)

const settleBound = Duration.seconds(5)

const decodeStopped = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.TaggedStruct("Stopped", {})))

const portCandidate = Random.nextIntBetween(20_000, 32_000)

const report = (result: Process.Output) =>
  `exited with ${result.exitCode}\n${Process.tail(`${result.stdout}\n${result.stderr}`)}`

const capabilities = [
  ChildProcessSpawner.ChildProcessSpawner,
  FileSystem.FileSystem,
  Path.Path,
  HttpClient.HttpClient,
  Digest.Digest,
] as const

type Capabilities = Context.Service.Identifier<(typeof capabilities)[number]>

const step = (
  name: string,
  input: {
    readonly command: ChildProcess.Command
    readonly check: (result: Process.Output) => boolean
  },
) => {
  const { command, check } = input

  return Process.output(command).pipe(
    Effect.mapError((cause) => ReleaseError.SmokeFailed.make({ step: name, detail: cause.message })),
    Effect.filterOrFail(check, (result) => ReleaseError.SmokeFailed.make({ step: name, detail: report(result) })),
    Effect.withSpan(`Release.smoke ${name}`),
  )
}

const exitsZero = (result: Process.Output) => result.exitCode === 0

const make = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const git = yield* Git.Git
  const github = yield* GitHub.GitHub

  const services = yield* Effect.context<Capabilities>().pipe(Effect.map(Context.pick(...capabilities)))

  const layout = yield* layoutOf(root)

  const expectStaged = (files: ReadonlyArray<{ readonly name: string; readonly file: string }>) =>
    Effect.filter(files, (staged) => Effect.map(fs.exists(staged.file), (found) => !found)).pipe(
      Effect.filterOrFail(
        (missing) => missing.length === 0,
        (missing) => ReleaseError.StagedFileMissing.make({ names: Array.map(missing, (staged) => staged.name) }),
      ),
    )

  const version = Effect.fn("Release.version")(function* (input: {
    readonly version: Model.Version
    readonly push: boolean
  }) {
    const pkg = yield* Model.readRootPackage(layout.packageJson)

    yield* git.status.pipe(
      Effect.filterOrFail(
        (status) => status.clean,
        () => ReleaseError.DirtyWorktree.make({}),
      ),
      Effect.filterOrFail(
        (status) => Option.contains(status.branch, main),
        (status) => ReleaseError.NotOnMain.make({ branch: Option.getOrElse(status.branch, () => "a detached HEAD") }),
      ),
    )

    const tag = Git.TagName.make(Model.releaseTag(input.version))
    const message = `chore(release): ${tag}`
    const head = yield* git.headCommit
    const maybeTagged = yield* git.tagCommit(tag)
    const bumped = pkg.version === input.version
    const done = bumped && Option.contains(maybeTagged, head)

    const releaseCommitAtHead = git.headSubject.pipe(
      Effect.filterOrFail(
        (subject) => subject === message,
        () => ReleaseError.VersionUnchanged.make({ version: input.version }),
      ),
      Effect.as(head),
    )

    const commitBump = Effect.gen(function* () {
      const text = yield* fs.readFileString(layout.packageJson)
      const next = text.replace(topLevelVersion, `$1"${input.version}"`)

      yield* Model.parseRootPackage({ text: next, file: layout.packageJson }).pipe(
        Effect.filterOrFail(
          (written) => written.version === input.version,
          () =>
            ReleaseError.InvalidPackageJson.make({
              file: layout.packageJson,
              issue: 'no top-level "version" line to update',
            }),
        ),
      )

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
      if (Option.isSome(maybeTagged)) {
        return yield* ReleaseError.TagExists.make({ tag })
      }

      const commit = yield* bumped ? releaseCommitAtHead : commitBump

      yield* git
        .createTag({ tag, message: tag })
        .pipe(Effect.mapError((cause) => ReleaseError.TagNotCreated.make({ tag, commit, cause })))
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
    const pkg = yield* Model.readRootPackage(layout.packageJson)

    yield* Model.releaseOf({ pkg, tag: input.tag })

    const target = yield* Stage.currentHost
    const binary = layout.binary(target)

    yield* fs.remove(layout.binaryDirectory(target), { recursive: true, force: true })

    yield* Process.runForStdout(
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

    return yield* Stage.stage({ layout, pkg, target, binary, notices: thirdPartyNotices })
  }, Effect.provideContext(services))

  const isolatedIn = (home: string) => ({
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    XDG_STATE_HOME: path.join(home, ".local", "state"),
    XDG_CACHE_HOME: path.join(home, ".cache"),
  })

  const check = Effect.fn("Release.check")(
    function* (input: { readonly tag: Option.Option<string> }) {
      const pkg = yield* Model.readRootPackage(layout.packageJson)

      yield* Model.releaseOf({ pkg, tag: input.tag })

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
                ReleaseError.CommandFailed.make({ command: `bun run ${script}`, detail: cause.message, cause }),
              ),
              Effect.filterOrFail(
                (exitCode) => exitCode === 0,
                (exitCode) => ReleaseError.CheckFailed.make({ check: script, exitCode }),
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
      const pkg = yield* Model.readRootPackage(layout.packageJson)
      const release = yield* Model.releaseOf({ pkg, tag: input.tag })
      const host = yield* Stage.currentHost
      const channelTag = Model.distTag(release.channel)

      const required = [
        { name: platformPackageName(host), file: layout.platformTarball(host, release.version) },
        { name: pkg.name, file: layout.launcherTarball(release.version) },
      ]

      yield* expectStaged(required)

      const otherTargets = yield* Effect.filter(
        Function.pipe(
          targets,
          Array.filter((target) => target.id !== host.id),
          Array.map((target) => layout.platformTarball(target, release.version)),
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
      ).pipe(Effect.mapError((cause) => ReleaseError.SmokeFailed.make({ step: "registry", detail: cause.message })))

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
        fs.readDirectory(installRoot, { recursive: true }).pipe(
          Effect.map((entries) => {
            const platforms = Function.pipe(
              entries,
              Array.map((entry) => Option.fromNullishOr(platformDirectory.exec(entry)?.[1])),
              Array.getSomes,
              Array.dedupe,
            )

            return Array.sort(platforms, Order.String)
          }),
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
        function* (installed: { readonly manager: string; readonly efftui: string }) {
          const { manager, efftui } = installed
          const name = `tui (${manager})`
          const failed = (detail: string) => ReleaseError.SmokeFailed.make({ step: name, detail })
          const port = yield* freePort(portCandidate).pipe(Effect.mapError((cause) => failed(cause.message)))
          const listening = `Server listening on port ${port}`

          const settings = yield* encodeSmokeConfig({ server: { port } }).pipe(Effect.orDie)

          yield* fs.writeFileString(config, settings)

          const quit = Effect.gen(function* () {
            const terminal = yield* spawnInTerminal([efftui], { cwd: project, env: terminalEnv }).pipe(
              Effect.mapError((cause) => failed(cause.message)),
            )

            const shown = terminal.output.pipe(Effect.map(Process.tail))

            const earlyExitCode = yield* Effect.raceFirst(
              terminal.printed(listening).pipe(Effect.as(Option.none<number>())),
              terminal.exitCode.pipe(Effect.asSome),
            ).pipe(
              Effect.timeoutOrElse({
                duration: processBound,
                orElse: () =>
                  Effect.flatMap(shown, (printed) => failed(`did not show ${listening} within 30 seconds\n${printed}`)),
              }),
              Effect.map(Option.getOrUndefined),
            )

            if (earlyExitCode !== undefined) {
              yield* terminal.closed.pipe(Effect.timeoutOption(settleBound))

              const printed = yield* shown

              return yield* failed(`exited with ${earlyExitCode} before it rendered\n${printed}`)
            }

            yield* terminal.write("q")

            const exitCode = yield* terminal.exitCode.pipe(
              Effect.timeoutOrElse({
                duration: processBound,
                orElse: () =>
                  Effect.flatMap(shown, (printed) => failed(`did not exit within 30 seconds of q\n${printed}`)),
              }),
            )

            const maybeCollecting = yield* terminal
              .printed("still collecting at")
              .pipe(Effect.timeoutOption(settleBound))

            if (exitCode !== 0 || Option.isNone(maybeCollecting)) {
              const printed = yield* shown

              return yield* failed(`exited with ${exitCode} after q\n${printed}`)
            }
          })

          yield* Effect.scoped(quit)

          yield* step(`session stop (${manager})`, {
            command: stopSession(efftui),
            check: (result) => exitsZero(result) && Option.isSome(decodeStopped(result.stdout)),
          })
        },
        (effect, installed) =>
          effect.pipe(
            Effect.onError(() =>
              Process.output(stopSession(installed.efftui)).pipe(
                Effect.timeoutOption(processBound),
                Effect.tapError((error) => Effect.logDebug("The smoke test could not stop its session", error)),
                Effect.ignore,
              ),
            ),
            Effect.withSpan(`Release.smoke tui (${installed.manager})`),
          ),
      )

      yield* Effect.forEach(
        installs,
        Effect.fnUntraced(function* (installation) {
          const { manager, install } = installation

          yield* step(`install (${manager})`, { command: install(installation.root), check: exitsZero })

          yield* installedPlatforms(installation.root).pipe(
            Effect.mapError((cause) =>
              ReleaseError.SmokeFailed.make({ step: `platform (${manager})`, detail: cause.message }),
            ),
            Effect.filterOrFail(
              (platforms) => platforms.length === 1 && platforms[0] === host.id,
              (platforms) =>
                ReleaseError.SmokeFailed.make({
                  step: `platform (${manager})`,
                  detail: `installed ${Array.match(platforms, {
                    onEmpty: () => "no platform package",
                    onNonEmpty: (installed) =>
                      Function.pipe(
                        installed,
                        Array.map((id) => `${pkg.name}-${id}`),
                        Array.join(", "),
                      ),
                  })}, expected only ${platformPackageName(host)}`,
                }),
            ),
          )

          const efftui = path.join(installation.root, "bin", "efftui")

          const installed = (args: ReadonlyArray<string>) =>
            ChildProcess.make(efftui, args, {
              cwd: project,
              env: { ...isolated, PATH: bin },
              extendEnv: false,
              forceKillAfter: "5 seconds",
            })

          yield* step(`--version (${manager})`, {
            command: installed(["--version"]),
            check: (result) => exitsZero(result) && result.stdout === `efftui v${release.version}\n`,
          })

          yield* step(`doctor (${manager})`, {
            command: installed(["doctor"]),
            check: (result) =>
              exitsZero(result) && Function.pipe(result.stdout, String.split("\n"), Array.contains("renderer: loaded")),
          })

          yield* tui({ manager, efftui })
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
    const pkg = yield* Model.readRootPackage(layout.packageJson)
    const release = yield* Model.releaseOf({ pkg, tag: input.tag })

    const packages = [
      ...Array.map(targets, (target) => ({
        name: platformPackageName(target),
        tarball: layout.platformTarball(target, release.version),
      })),
      { name: pkg.name, tarball: layout.launcherTarball(release.version) },
    ]

    yield* expectStaged(Array.map(packages, (candidate) => ({ name: candidate.name, file: candidate.tarball })))

    yield* Effect.forEach(
      packages,
      Effect.fnUntraced(function* (candidate) {
        const file = path.basename(candidate.tarball)
        const expected = `${candidate.name}@${release.version}`

        const embedded = yield* Npm.packedManifest(candidate.tarball)

        yield* decodeEmbeddedManifest(embedded).pipe(
          Effect.map((manifest) => `${manifest.name}@${manifest.version}`),
          Effect.orElseSucceed(() => "an unreadable package.json"),
          Effect.filterOrFail(
            (actual) => actual === expected,
            (actual) => ReleaseError.TarballMismatch.make({ file, expected, actual }),
          ),
        )
      }),
      { concurrency: 1, discard: true },
    )

    return yield* Effect.forEach(
      packages,
      Effect.fnUntraced(function* (candidate) {
        const alreadyPublished = yield* Npm.isPublished(candidate.name, release.version)

        if (alreadyPublished && !input.dryRun) {
          return PublishOutcome.AlreadyPublished({ name: candidate.name })
        }

        const published = yield* Npm.publishTarball({
          tarball: candidate.tarball,
          cwd: layout.artifacts,
          distTag: Model.distTag(release.channel),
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
    const pkg = yield* Model.readRootPackage(layout.packageJson)
    const release = yield* Model.releaseOf({ pkg, tag: Option.some(input.tag) })

    const staged = Array.map(targets, (target) => ({ name: archiveName(target), path: layout.archive(target) }))

    const archives = Array.sort(
      staged,
      Order.mapInput(Order.String, (archive: { readonly name: string }) => archive.name),
    )

    yield* expectStaged(Array.map(archives, (archive) => ({ name: archive.name, file: archive.path })))

    const hashed = yield* Effect.forEach(
      archives,
      (archive) =>
        fs.readFile(archive.path).pipe(
          Effect.flatMap(sha256),
          Effect.map((digest) => ({ ...archive, sha256: digest })),
        ),
      { concurrency: 1 },
    )

    const checksums = Function.pipe(
      hashed,
      Array.map((archive) => `${archive.sha256}  ${archive.name}\n`),
      Array.join(""),
    )

    yield* fs.writeFileString(layout.checksums, checksums)

    const checksumsDigest = yield* sha256(new TextEncoder().encode(checksums))
    const assets = [...hashed, { name: "SHA256SUMS", path: layout.checksums, sha256: checksumsDigest }]

    const published = yield* github.ensureRelease({
      tag: Model.releaseTag(release.version),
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
      readonly version: Model.Version
      readonly push: boolean
    }) => Effect.Effect<
      void,
      | ReleaseError.InvalidPackageJson
      | ReleaseError.DirtyWorktree
      | ReleaseError.NotOnMain
      | ReleaseError.TagExists
      | ReleaseError.VersionUnchanged
      | ReleaseError.TagNotCreated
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
      Stage.StagedTarget,
      | ReleaseError.TagMismatch
      | ReleaseError.InvalidTag
      | ReleaseError.InvalidPackageJson
      | ReleaseError.UnsupportedHost
      | ReleaseError.CommandFailed
      | ReleaseError.NoticeInventoryMismatch
      | ReleaseError.LauncherNotSelfContained
      | ReleaseError.StagedContentMismatch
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
      | ReleaseError.TagMismatch
      | ReleaseError.InvalidTag
      | ReleaseError.InvalidPackageJson
      | ReleaseError.CheckFailed
      | ReleaseError.CommandFailed
      | PlatformError.PlatformError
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
      | ReleaseError.TagMismatch
      | ReleaseError.InvalidTag
      | ReleaseError.InvalidPackageJson
      | ReleaseError.UnsupportedHost
      | ReleaseError.StagedFileMissing
      | ReleaseError.SmokeFailed
      | ReleaseError.CommandFailed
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
      | ReleaseError.TagMismatch
      | ReleaseError.InvalidTag
      | ReleaseError.InvalidPackageJson
      | ReleaseError.StagedFileMissing
      | ReleaseError.TarballMismatch
      | ReleaseError.RegistryUnavailable
      | ReleaseError.CommandFailed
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
      | ReleaseError.TagMismatch
      | ReleaseError.InvalidTag
      | ReleaseError.InvalidPackageJson
      | ReleaseError.StagedFileMissing
      | RequestFailed
      | AssetConflict
      | Config.ConfigError
      | PlatformError.PlatformError
    >
  }
>()("@markvella/efftui/release/Release") {}

/** Release over the checkout at `root`. Requires Git, GitHub, HttpClient and the Bun platform services. */
export const releaseLayer = (root: string) => Layer.effect(Release, make(root))
