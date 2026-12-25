import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Path from "effect/Path"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as String from "effect/String"
import * as Struct from "effect/Struct"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { Git } from "@efftui/release/git/Git.ts"
import { GitHub } from "@efftui/release/github/GitHub.ts"
import { releaseServices } from "@efftui/release/testing/release-services.ts"
import * as StubBinary from "@efftui/release/testing/stub-binary.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { Release, releaseLayer } from "./Release.ts"
import * as ReleaseError from "./error.ts"
import { output, runForStdout } from "./process.ts"
import { currentHost } from "./stage.ts"
import { platformPackageName, targets } from "./targets.ts"

const it = testEffect(releaseServices)

const PackageJson = Schema.fromJsonString(Schema.JsonObject)

const decodePackageJson = Schema.decodeEffect(PackageJson)

const encodePackageJson = Schema.encodeEffect(PackageJson)

const smokeIn = (root: string, maybeTag: Option.Option<string>) =>
  Release.use((release) => release.smoke({ tag: maybeTag })).pipe(
    Effect.provide(releaseLayer(root).pipe(Layer.provide([Layer.mock(Git)({}), Layer.mock(GitHub)({})]))),
  )

const [, , linuxX64] = targets

const platformManifest = Function.pipe(
  `
|{
|  "name": "@markvella/efftui-linux-x64",
|  "version": "9.9.9",
|  "description": "efftui binary for linux-x64. Install @markvella/efftui instead.",
|  "license": "MIT",
|  "repository": {
|    "type": "git",
|    "url": "git+https://github.com/mark-vella/efftui.git"
|  },
|  "os": [
|    "linux"
|  ],
|  "cpu": [
|    "x64"
|  ],
|  "libc": [
|    "glibc"
|  ],
|  "files": [
|    "bin",
|    "LICENSE",
|    "THIRD-PARTY-NOTICES.txt",
|    "licenses"
|  ],
|  "publishConfig": {
|    "access": "public"
|  }
|}
`,
  String.stripMargin,
  String.trimStart,
)

const launcherManifest = Function.pipe(
  `
|{
|  "name": "@markvella/efftui",
|  "version": "9.9.9",
|  "description": "A terminal UI for Effect Dev Tools",
|  "license": "MIT",
|  "repository": {
|    "type": "git",
|    "url": "git+https://github.com/mark-vella/efftui.git"
|  },
|  "homepage": "https://github.com/mark-vella/efftui#readme",
|  "bugs": {
|    "url": "https://github.com/mark-vella/efftui/issues"
|  },
|  "type": "module",
|  "bin": {
|    "efftui": "bin/efftui.js"
|  },
|  "files": [
|    "bin",
|    "skills",
|    "README.md",
|    "LICENSE"
|  ],
|  "engines": {
|    "node": ">=18"
|  },
|  "optionalDependencies": {
|    "@markvella/efftui-darwin-arm64": "9.9.9",
|    "@markvella/efftui-linux-arm64": "9.9.9",
|    "@markvella/efftui-linux-x64": "9.9.9"
|  },
|  "publishConfig": {
|    "access": "public"
|  }
|}
`,
  String.stripMargin,
  String.trimStart,
)

const listing = (archive: string) =>
  runForStdout(ChildProcess.make("tar", ["-tvzf", archive], { forceKillAfter: "5 seconds" }), "tar -tvzf").pipe(
    Effect.map((printed) => {
      const entries = Function.pipe(
        printed,
        String.trimEnd,
        String.split("\n"),
        Array.map((line) => {
          const fields = String.split(line, /\s+/)

          return `${fields[0]} ${Array.lastNonEmpty(fields)}`
        }),
      )

      return Array.sort(entries, Order.String)
    }),
  )

const extracted = (archive: string, entry: string) =>
  runForStdout(ChildProcess.make("tar", ["-xzOf", archive, entry], { forceKillAfter: "5 seconds" }), "tar -xzOf")

const muslLinux =
  "data:text/javascript,process.report.getReport = () => ({ header: {} }); Object.defineProperty(process, 'platform', { value: 'linux' })"

const installedLauncher = Effect.fnUntraced(function* (binary: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const layout = yield* StubBinary.stubCheckout("9.9.9")
  const host = yield* currentHost
  const platformDirectory = layout.platformDirectory(host)
  const installed = path.join(layout.launcherDirectory, "node_modules", platformPackageName(host))

  yield* StubBinary.stageStub(layout, { target: host })
  yield* fs.writeFileString(path.join(platformDirectory, "bin", "efftui"), binary)
  yield* fs.makeDirectory(path.dirname(installed), { recursive: true })
  yield* fs.symlink(platformDirectory, installed)

  return path.join(layout.launcherDirectory, "bin", "efftui.js")
})

describe("release stage", () => {
  it.live(
    "stages the platform and launcher packages, packs an executable binary, and stages the same manifests again",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const layout = yield* StubBinary.stubCheckout("9.9.9")
        const platformJson = path.join(layout.platformDirectory(linuxX64), "package.json")
        const launcherJson = path.join(layout.launcherDirectory, "package.json")

        const staged = yield* StubBinary.stageStub(layout, { target: linuxX64 })

        const platformText = yield* fs.readFileString(platformJson)
        const launcherText = yield* fs.readFileString(launcherJson)
        const platformFiles = yield* listing(staged.platformTarball)
        const launcherFiles = yield* listing(staged.launcherTarball)
        const archiveFiles = yield* listing(staged.archive)

        expect(platformText).toBe(platformManifest)
        expect(launcherText).toBe(launcherManifest)
        expect(path.basename(staged.platformTarball)).toBe("markvella-efftui-linux-x64-9.9.9.tgz")
        expect(path.basename(staged.launcherTarball)).toBe("markvella-efftui-9.9.9.tgz")
        expect(path.basename(staged.archive)).toBe("efftui-linux-x64.tar.gz")
        expect(platformFiles).toEqual([
          "-rw-r--r-- package/LICENSE",
          "-rw-r--r-- package/THIRD-PARTY-NOTICES.txt",
          "-rw-r--r-- package/licenses/bun/LICENSE",
          "-rw-r--r-- package/licenses/bun/vendor/zlib/LICENSE",
          "-rw-r--r-- package/package.json",
          "-rwxr-xr-x package/bin/efftui",
        ])
        expect(launcherFiles).toEqual([
          "-rw-r--r-- package/LICENSE",
          "-rw-r--r-- package/README.md",
          "-rw-r--r-- package/package.json",
          "-rw-r--r-- package/skills/efftui/SKILL.md",
          "-rwxr-xr-x package/bin/efftui.js",
        ])
        expect(archiveFiles).toEqual([
          "-rw-r--r-- LICENSE",
          "-rw-r--r-- THIRD-PARTY-NOTICES.txt",
          "-rw-r--r-- licenses/bun/LICENSE",
          "-rw-r--r-- licenses/bun/vendor/zlib/LICENSE",
          "-rwxr-xr-x efftui",
          "drwxr-xr-x licenses/",
          "drwxr-xr-x licenses/bun/",
          "drwxr-xr-x licenses/bun/vendor/",
          "drwxr-xr-x licenses/bun/vendor/zlib/",
        ])

        for (const [archive, prefix] of [
          [staged.platformTarball, "package/"],
          [staged.archive, ""],
        ] as const) {
          const noticesText = yield* extracted(archive, `${prefix}THIRD-PARTY-NOTICES.txt`)
          const bunLicense = yield* extracted(archive, `${prefix}licenses/bun/LICENSE`)
          const zlibLicense = yield* extracted(archive, `${prefix}licenses/bun/vendor/zlib/LICENSE`)

          expect(noticesText).toBe("THIRD-PARTY NOTICES for the stub\n")
          expect(bunLicense).toBe("the stub Bun license\n")
          expect(zlibLicense).toBe("the stub zlib license\n")
        }

        const launcherScript = yield* fs.readFileString(path.join(layout.launcherDirectory, "bin", "efftui.js"))

        expect(String.split(launcherScript, "\n")[0]).toBe("#!/usr/bin/env node")

        yield* fs.remove(layout.bunLicenses, { recursive: true })

        const restaged = yield* StubBinary.stageStub(layout, { target: linuxX64 })

        const restagedPlatformText = yield* fs.readFileString(platformJson)
        const restagedLauncherText = yield* fs.readFileString(launcherJson)
        const restagedPlatformFiles = yield* listing(restaged.platformTarball)
        const restagedArchiveFiles = yield* listing(restaged.archive)

        expect(restagedPlatformText).toBe(platformManifest)
        expect(restagedLauncherText).toBe(launcherManifest)
        expect(restagedPlatformFiles).toEqual([
          "-rw-r--r-- package/LICENSE",
          "-rw-r--r-- package/THIRD-PARTY-NOTICES.txt",
          "-rw-r--r-- package/package.json",
          "-rwxr-xr-x package/bin/efftui",
        ])
        expect(restagedArchiveFiles).toEqual([
          "-rw-r--r-- LICENSE",
          "-rw-r--r-- THIRD-PARTY-NOTICES.txt",
          "-rwxr-xr-x efftui",
        ])
      }),
    60_000,
  )

  it.live(
    "fails when the launcher bundles code from an installed package, naming it",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const layout = yield* StubBinary.stubCheckout("9.9.9")
        const dependency = path.join(layout.root, "node_modules", "left-pad")

        yield* fs.makeDirectory(dependency, { recursive: true })
        yield* fs.writeFileString(path.join(dependency, "package.json"), '{ "name": "left-pad", "main": "index.js" }')
        yield* fs.writeFileString(path.join(dependency, "index.js"), `module.exports = (text) => \` \${text}\`\n`)
        const launcher = yield* fs.readFileString(layout.launcherSource)

        yield* fs.writeFileString(
          layout.launcherSource,
          `${launcher}\nimport leftPad from "left-pad"\nconsole.log(leftPad(""))\n`,
        )

        const error = yield* StubBinary.stageStub(layout, { target: linuxX64 }).pipe(Effect.flip)

        expect(error).toEqual(
          ReleaseError.LauncherNotSelfContained.make({ inputs: ["node_modules/left-pad/index.js"] }),
        )
      }),
    60_000,
  )

  it.live(
    "fails when the platform tarball leaves out a licenses/ file, naming the tarball and the file",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const layout = yield* StubBinary.stubCheckout("9.9.9")

        yield* fs.writeFileString(path.join(layout.bunLicenses, "LICENSE.orig"), "dropped by npm pack\n")

        const error = yield* StubBinary.stageStub(layout, { target: linuxX64 }).pipe(Effect.flip)

        expect(error).toEqual(
          ReleaseError.StagedContentMismatch.make({
            artifact: "markvella-efftui-linux-x64-9.9.9.tgz",
            entry: "licenses/bun/LICENSE.orig",
          }),
        )
        expect(error.message).toBe(
          "markvella-efftui-linux-x64-9.9.9.tgz does not hold licenses/bun/LICENSE.orig as staged; npm pack or tar left it out, so rename or remove that file under licenses/",
        )
      }),
    60_000,
  )
})

describe("release smoke", () => {
  const passing = [
    { version: "9.9.9", tag: "v9.9.9" },
    { version: "9.9.9-rc.1", tag: "v9.9.9-rc.1" },
  ]

  for (const { version, tag } of passing) {
    it.live(
      `installs ${version} by its dist-tag with npm and Bun, picking this machine's package, and drives its TUI`,
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const layout = yield* StubBinary.stubCheckout(version)
          const host = yield* currentHost
          const other = yield* Effect.fromOption(Array.findFirst(targets, (target) => target.id !== host.id))

          yield* StubBinary.stageStub(layout, { target: other })
          yield* StubBinary.stageStub(layout, { target: host })

          yield* smokeIn(layout.root, Option.some(tag))

          const log = yield* fs.readFileString(StubBinary.invocationLog(layout))
          const invocations: ReadonlyArray<string> = Function.pipe(log, String.trimEnd, String.split("\n"))
          const perManager = ["[--version]", "[doctor]", "[]", "[tui read q]", "[session stop]"]

          expect(invocations).toEqual([...perManager, ...perManager])
        }),
      90_000,
    )
  }

  it.live(
    "fails at the npm install's TUI as soon as the binary exits before rendering, and stops the session",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const layout = yield* StubBinary.stubCheckout("9.9.9")
        const host = yield* currentHost

        yield* StubBinary.stageStub(layout, { target: host, behaviour: "exits before rendering" })

        const error = yield* smokeIn(layout.root, Option.none()).pipe(Effect.flip)

        const log = yield* fs.readFileString(StubBinary.invocationLog(layout))

        expect(error).toEqual(
          ReleaseError.SmokeFailed.make({
            step: "tui (npm)",
            detail: "exited with 1 before it rendered\nrenderer: failed to load",
          }),
        )
        expect(Function.pipe(log, String.trimEnd, String.split("\n"))).toEqual([
          "[--version]",
          "[doctor]",
          "[]",
          "[session stop]",
        ])
      }),
    60_000,
  )

  it.live(
    "stops the session again when the npm install's session stop step fails",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const layout = yield* StubBinary.stubCheckout("9.9.9")
        const host = yield* currentHost

        yield* StubBinary.stageStub(layout, { target: host, behaviour: "session stop fails" })

        const error = yield* smokeIn(layout.root, Option.none()).pipe(Effect.flip)

        const log = yield* fs.readFileString(StubBinary.invocationLog(layout))

        expect(error).toEqual(
          ReleaseError.SmokeFailed.make({ step: "session stop (npm)", detail: "exited with 1\n\nno session answered" }),
        )
        expect(Function.pipe(log, String.trimEnd, String.split("\n"))).toEqual([
          "[--version]",
          "[doctor]",
          "[]",
          "[tui read q]",
          "[session stop]",
          "[session stop]",
        ])
      }),
    60_000,
  )

  it.live(
    "fails at the npm install's platform step when another target's package installs too",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const layout = yield* StubBinary.stubCheckout("9.9.9")
        const host = yield* currentHost
        const other = yield* Effect.fromOption(Array.findFirst(targets, (target) => target.id !== host.id))
        const unpacked = path.join(layout.root, "unpacked")
        const manifest = path.join(unpacked, "package", "package.json")

        const { platformTarball } = yield* StubBinary.stageStub(layout, { target: other })

        yield* StubBinary.stageStub(layout, { target: host })
        yield* fs.makeDirectory(unpacked)
        yield* runForStdout(
          ChildProcess.make("tar", ["-xzf", platformTarball, "-C", unpacked], { forceKillAfter: "5 seconds" }),
          "tar -xzf",
        )

        const staged = yield* fs.readFileString(manifest).pipe(Effect.flatMap(decodePackageJson))
        const anyPlatform = yield* encodePackageJson(Struct.omit(staged, ["os", "cpu", "libc"]))

        yield* fs.writeFileString(manifest, anyPlatform)
        yield* runForStdout(
          ChildProcess.make("tar", ["-czf", platformTarball, "-C", unpacked, "package"], {
            forceKillAfter: "5 seconds",
          }),
          "tar -czf",
        )

        const error = yield* smokeIn(layout.root, Option.none()).pipe(Effect.flip)
        const installed = Array.sort([platformPackageName(other), platformPackageName(host)], Order.String)

        expect(error).toEqual(
          ReleaseError.SmokeFailed.make({
            step: "platform (npm)",
            detail: `installed ${Array.join(installed, ", ")}, expected only ${platformPackageName(host)}`,
          }),
        )
      }),
    60_000,
  )

  it.live(
    "fails at the npm install's doctor when the binary's doctor fails",
    () =>
      Effect.gen(function* () {
        const layout = yield* StubBinary.stubCheckout("9.9.9")
        const host = yield* currentHost

        yield* StubBinary.stageStub(layout, { target: host, behaviour: "doctor fails" })

        const error = yield* smokeIn(layout.root, Option.none()).pipe(Effect.flip)

        expect(error).toEqual(
          ReleaseError.SmokeFailed.make({
            step: "doctor (npm)",
            detail: "exited with 1\nefftui v9.9.9\nplatform: stub\n\nrenderer: failed",
          }),
        )
      }),
    60_000,
  )

  it.live(
    "fails at the node step when the node on PATH is Bun",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const layout = yield* StubBinary.stubCheckout("9.9.9")
        const host = yield* currentHost
        const bunAsNode = path.join(layout.root, "bun-as-node")

        yield* StubBinary.stageStub(layout, { target: host })
        yield* fs.makeDirectory(bunAsNode)
        yield* fs.symlink(process.execPath, path.join(bunAsNode, "node"))

        const result = yield* output(
          ChildProcess.make(process.execPath, [path.join(import.meta.dirname, "main.ts"), "smoke"], {
            cwd: layout.root,
            env: { PATH: bunAsNode },
            extendEnv: true,
            forceKillAfter: "5 seconds",
          }),
        )

        expect(result.exitCode).toBe(1)
        expect(String.split(result.stdout, "\n")[0]).toEndWith(
          "Release.SmokeFailed: Smoke step node failed: the node on PATH is Bun; put Node on PATH",
        )
      }),
    60_000,
  )

  it.live("names the host packages that were not staged", () =>
    Effect.gen(function* () {
      const layout = yield* StubBinary.stubCheckout("9.9.9")
      const host = yield* currentHost

      const error = yield* smokeIn(layout.root, Option.none()).pipe(Effect.flip)

      expect(error).toEqual(
        ReleaseError.StagedFileMissing.make({ names: [`@markvella/efftui-${host.id}`, "@markvella/efftui"] }),
      )
    }),
  )
})

describe("release launcher", () => {
  it.live(
    "names the supported platforms when this one has no package, and asks for a reinstall when its package is missing",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const layout = yield* StubBinary.stubCheckout("9.9.9")
        const host = yield* currentHost
        const manifest = path.join(layout.launcherDirectory, "package.json")

        const launcher = ChildProcess.make(
          "node",
          [path.join(layout.launcherDirectory, "bin", "efftui.js"), "--version"],
          { forceKillAfter: "5 seconds" },
        )

        yield* StubBinary.stageStub(layout, { target: host })

        const unresolved = yield* output(launcher)

        expect(unresolved).toEqual({
          exitCode: 1,
          stdout: "",
          stderr: `efftui could not find @markvella/efftui-${host.id}, which holds the efftui binary for ${host.id}.\nReinstall @markvella/efftui without --omit=optional (or --no-optional) so npm installs it.\n`,
        })

        const unsupportedManifest = yield* encodePackageJson({
          name: "@markvella/efftui",
          type: "module",
          optionalDependencies: { "@markvella/efftui-plan9-mips": "9.9.9" },
        })

        yield* fs.writeFileString(manifest, unsupportedManifest)

        const unsupported = yield* output(launcher)

        expect(unsupported).toEqual({
          exitCode: 1,
          stdout: "",
          stderr: `efftui does not run on ${host.id}.\nSupported platforms: plan9-mips.\n`,
        })
      }),
    60_000,
  )

  it.live(
    "asks for a reinstall when its package.json lacks a name or optionalDependencies",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const layout = yield* StubBinary.stubCheckout("9.9.9")
        const host = yield* currentHost
        const manifest = path.join(layout.launcherDirectory, "package.json")

        const launcher = ChildProcess.make(
          "node",
          [path.join(layout.launcherDirectory, "bin", "efftui.js"), "--version"],
          { forceKillAfter: "5 seconds" },
        )

        yield* StubBinary.stageStub(layout, { target: host })

        const malformed = [
          { type: "module", optionalDependencies: { "@markvella/efftui-plan9-mips": "9.9.9" } },
          { name: "@markvella/efftui", type: "module" },
          { name: "@markvella/efftui", type: "module", optionalDependencies: null },
          { name: "@markvella/efftui", type: "module", optionalDependencies: "@markvella/efftui-plan9-mips" },
        ]

        for (const fields of malformed) {
          const manifestText = yield* encodePackageJson(fields)

          yield* fs.writeFileString(manifest, manifestText)

          const result = yield* output(launcher)

          expect(result).toEqual({
            exitCode: 1,
            stdout: "",
            stderr:
              "efftui could not read its package.json, which needs a name and optionalDependencies.\nReinstall efftui.\n",
          })
        }
      }),
    60_000,
  )

  it.live(
    "on musl Linux, names the supported platforms and says Linux needs glibc instead of asking for a reinstall",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const layout = yield* StubBinary.stubCheckout("9.9.9")
        const host = yield* currentHost

        yield* StubBinary.stageStub(layout, { target: host })

        const result = yield* output(
          ChildProcess.make(
            "node",
            ["--import", muslLinux, path.join(layout.launcherDirectory, "bin", "efftui.js"), "--version"],
            { forceKillAfter: "5 seconds" },
          ),
        )

        expect(result).toEqual({
          exitCode: 1,
          stdout: "",
          stderr:
            "efftui does not run on musl Linux. Its Linux builds need glibc.\nSupported platforms: darwin-arm64, linux-arm64, linux-x64.\n",
        })
      }),
    60_000,
  )

  it.live(
    "passes every argument to the binary unchanged",
    () =>
      Effect.gen(function* () {
        const launcher = yield* installedLauncher("#!/bin/sh\nprintf '[%s]\\n' \"$@\"\n")

        const result = yield* output(
          ChildProcess.make("node", [launcher, "doctor", "--a", "b c", ""], { forceKillAfter: "5 seconds" }),
        )

        expect(result).toEqual({ exitCode: 0, stdout: "[doctor]\n[--a]\n[b c]\n[]\n", stderr: "" })
      }),
    60_000,
  )

  it.live(
    "exits with the binary's exit code",
    () =>
      Effect.gen(function* () {
        const launcher = yield* installedLauncher("#!/bin/sh\nexit 3\n")

        const result = yield* output(ChildProcess.make("node", [launcher], { forceKillAfter: "5 seconds" }))

        expect(result).toEqual({ exitCode: 3, stdout: "", stderr: "" })
      }),
    60_000,
  )

  it.live(
    "ends the binary when it receives SIGTERM, and exits 143",
    () =>
      Effect.gen(function* () {
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const launcher = yield* installedLauncher("#!/bin/sh\necho $$\nexec sleep 30 </dev/null >/dev/null 2>&1\n")

        const handle = yield* spawner.spawn(
          ChildProcess.make("node", [launcher], { detached: false, forceKillAfter: "5 seconds" }),
        )

        const binary = yield* handle.stdout.pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.runHead,
          Effect.flatMap(Effect.fromOption),
        )

        yield* Effect.addFinalizer(() =>
          ChildProcess.make("kill", ["-KILL", binary], { forceKillAfter: "5 seconds" }).pipe(output, Effect.ignore),
        )
        yield* runForStdout(
          ChildProcess.make("kill", ["-TERM", `${handle.pid}`], { forceKillAfter: "5 seconds" }),
          "kill -TERM",
        )

        const exit = yield* Effect.exit(handle.exitCode)

        const probe = yield* output(ChildProcess.make("kill", ["-0", binary], { forceKillAfter: "5 seconds" }))

        expect(probe.exitCode).toBe(1)
        expect(exit).toEqual(Exit.succeed(ChildProcessSpawner.ExitCode(143)))
      }),
    60_000,
  )
})
