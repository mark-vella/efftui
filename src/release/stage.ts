import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as FileSystem from "effect/FileSystem"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Path from "effect/Path"
import * as ChildProcess from "effect/process/ChildProcess"

import * as ReleaseError from "./error.ts"
import type { Layout } from "./layout.ts"
import * as Manifest from "./manifest.ts"
import type { RootPackage } from "./model.ts"
import { readMetafile, thirdPartyInputs } from "./notices/notices.ts"
import { pack } from "./npm.ts"
import { runForStdout } from "./process.ts"
import { hostTarget } from "./targets.ts"
import type { Target } from "./targets.ts"

export type StagedTarget = {
  readonly target: Target
  readonly platformTarball: string
  readonly launcherTarball: string
  readonly archive: string
}

const executable = 0o755

const noticesFile = "THIRD-PARTY-NOTICES.txt"

export const currentHost = Effect.suspend(() => {
  const { platform, arch } = process

  return Effect.fromOption(hostTarget({ platform, arch }), () => ReleaseError.UnsupportedHost.make({ platform, arch }))
})

const expectPacked = Effect.fnUntraced(function* (
  packed: {
    readonly filename: string
    readonly files: ReadonlyArray<{ readonly path: string; readonly mode: number }>
  },
  expected: { readonly filename: string; readonly executable: Option.Option<string> },
) {
  if (packed.filename !== expected.filename) {
    return yield* ReleaseError.CommandFailed.make({
      command: "npm pack",
      detail: `wrote ${packed.filename}, expected ${expected.filename}`,
    })
  }

  const file = Option.getOrUndefined(expected.executable)

  if (file !== undefined && !Array.some(packed.files, (entry) => entry.path === file && entry.mode === executable)) {
    return yield* ReleaseError.CommandFailed.make({
      command: "npm pack",
      detail: `${file} in ${packed.filename} is not mode 755`,
    })
  }
})

const filesUnder = Effect.fnUntraced(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  const entries = yield* fs
    .readDirectory(directory, { recursive: true })
    .pipe(Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed<ReadonlyArray<string>>([])))

  const files = yield* Effect.filter(entries, (entry) =>
    Effect.map(fs.stat(path.join(directory, entry)), (info) => info.type === "File"),
  )

  return Array.sort(files, Order.String)
})

const expectContents = Effect.fnUntraced(function* (
  archive: string,
  input: {
    readonly prefix: string
    readonly expected: ReadonlyArray<{ entry: string; bytes: Uint8Array }>
  },
) {
  const { prefix, expected } = input

  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const extracted = yield* fs.makeTempDirectoryScoped({ prefix: "efftui-stage-check-" })

  yield* runForStdout(
    ChildProcess.make("tar", ["-xzf", archive, "-C", extracted], { forceKillAfter: "5 seconds" }),
    "tar -xzf",
  )

  yield* Effect.forEach(
    expected,
    Effect.fnUntraced(function* (expectedFile) {
      const { entry, bytes } = expectedFile
      const file = path.join(extracted, prefix, entry)

      yield* fs.readFile(file).pipe(
        Effect.asSome,
        Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
        Effect.filterOrFail(
          (maybeContent) => Option.exists(maybeContent, (content) => Equal.equals(content, bytes)),
          () => ReleaseError.StagedContentMismatch.make({ artifact: path.basename(archive), entry }),
        ),
      )
    }),
    { concurrency: 1, discard: true },
  )
}, Effect.scoped)

/**
 * Stages `binary` as `target`'s platform package, with `notices` as its `THIRD-PARTY-NOTICES.txt` and a copy of the
 * checkout's `licenses/bun/` tree when it has one, stages the launcher package, and packs both plus the release archive
 * into the artifacts directory. The platform tarball and the archive are checked to hold the notices and every
 * `licenses/bun/` file byte for byte, and the launcher to bundle nothing from installed packages. Staging again replaces
 * the previous output.
 */
export const stage = Effect.fn("Release.stage")(function* (input: {
  readonly layout: Layout
  readonly pkg: RootPackage
  readonly target: Target
  readonly binary: string
  readonly notices: string
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { layout, pkg, target } = input
  const platformDirectory = layout.platformDirectory(target)
  const launcherDirectory = layout.launcherDirectory
  const platformBinary = path.join(platformDirectory, "bin", "efftui")
  const launcherScript = path.join(launcherDirectory, "bin", "efftui.js")
  const licenses = yield* filesUnder(layout.bunLicenses)

  yield* Effect.forEach(
    [platformDirectory, launcherDirectory],
    (directory) => fs.remove(directory, { recursive: true, force: true }),
    { concurrency: 1 },
  )

  yield* Effect.forEach(
    [path.dirname(platformBinary), path.dirname(launcherScript), layout.artifacts],
    (directory) => fs.makeDirectory(directory, { recursive: true }),
    { concurrency: 1 },
  )

  yield* fs.copyFile(input.binary, platformBinary)
  yield* fs.chmod(platformBinary, executable)
  yield* fs.copyFile(layout.license, path.join(platformDirectory, "LICENSE"))
  yield* fs.writeFileString(path.join(platformDirectory, noticesFile), input.notices)

  if (Array.isReadonlyArrayNonEmpty(licenses)) {
    yield* fs.copy(layout.bunLicenses, path.join(platformDirectory, "licenses", "bun"))
  }

  yield* fs.copyFile(layout.license, path.join(launcherDirectory, "LICENSE"))
  yield* fs.copyFile(layout.readme, path.join(launcherDirectory, "README.md"))
  yield* fs.copy(layout.skills, path.join(launcherDirectory, "skills"))

  const platformPackageJson = yield* Manifest.manifestJson(Manifest.platformManifest({ pkg, target }))
  const launcherPackageJson = yield* Manifest.manifestJson(Manifest.launcherManifest(pkg))

  yield* fs.writeFileString(path.join(platformDirectory, "package.json"), platformPackageJson)
  yield* fs.writeFileString(path.join(launcherDirectory, "package.json"), launcherPackageJson)

  yield* runForStdout(
    ChildProcess.make(
      process.execPath,
      [
        "build",
        "--target=node",
        "--format=esm",
        `--metafile=${layout.launcherMetafile}`,
        "--outfile",
        launcherScript,
        layout.launcherSource,
      ],
      { cwd: layout.root, forceKillAfter: "5 seconds" },
    ),
    "bun build (launcher)",
  )

  const launcherInputs = yield* readMetafile(layout.launcherMetafile)
  const bundled = thirdPartyInputs(launcherInputs)

  if (Array.isReadonlyArrayNonEmpty(bundled)) {
    return yield* ReleaseError.LauncherNotSelfContained.make({ inputs: bundled })
  }

  yield* fs.chmod(launcherScript, executable)

  const platformTarball = layout.platformTarball(target, pkg.version)
  const launcherTarball = layout.launcherTarball(pkg.version)
  const platformPacked = yield* pack(platformDirectory, layout.artifacts)

  yield* expectPacked(platformPacked, {
    filename: path.basename(platformTarball),
    executable: Option.some("bin/efftui"),
  })

  const launcherPacked = yield* pack(launcherDirectory, layout.artifacts)

  yield* expectPacked(launcherPacked, { filename: path.basename(launcherTarball), executable: Option.none() })

  const archive = layout.archive(target)

  yield* runForStdout(
    ChildProcess.make(
      "tar",
      [
        "-czf",
        archive,
        "-C",
        path.dirname(platformBinary),
        "efftui",
        "-C",
        platformDirectory,
        "LICENSE",
        noticesFile,
        ...(Array.isReadonlyArrayNonEmpty(licenses) ? ["licenses"] : []),
      ],
      { forceKillAfter: "5 seconds" },
    ),
    "tar",
  )

  const licenseContents = yield* Effect.forEach(
    licenses,
    (file) =>
      Effect.map(fs.readFile(path.join(layout.bunLicenses, file)), (bytes) => ({
        entry: path.join("licenses", "bun", file),
        bytes,
      })),
    { concurrency: 1 },
  )

  const expected = [{ entry: noticesFile, bytes: new TextEncoder().encode(input.notices) }, ...licenseContents]

  yield* expectContents(platformTarball, { prefix: "package", expected })
  yield* expectContents(archive, { prefix: "", expected })

  const staged: StagedTarget = { target, platformTarball, launcherTarball, archive }

  return staged
})
