import { expect } from "bun:test"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as String from "effect/String"

import { it } from "@efftui/testing/effect-test.ts"

import * as Manifest from "./manifest.ts"
import { Version } from "./model.ts"
import type { RootPackage } from "./model.ts"
import { targets } from "./targets.ts"

const rootPackage: RootPackage = {
  name: "@markvella/efftui",
  version: Version.make("0.2.0"),
  description: "A terminal UI for Effect Dev Tools",
  license: "MIT",
  repository: { type: "git", url: "git+https://github.com/mark-vella/efftui.git" },
  homepage: "https://github.com/mark-vella/efftui#readme",
  bugs: { url: "https://github.com/mark-vella/efftui/issues" },
}

const linuxManifest = Function.pipe(
  `
|{
|  "name": "@markvella/efftui-linux-x64",
|  "version": "0.2.0",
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

it.effect("a linux platform package is restricted to its os, cpu and glibc and ships the binary with its notices", () =>
  Effect.gen(function* () {
    const [, , linuxX64] = targets
    const json = yield* Manifest.manifestJson(Manifest.platformManifest({ pkg: rootPackage, target: linuxX64 }))

    expect(json).toBe(linuxManifest)
  }),
)

it.effect("the darwin platform package has no libc restriction", () =>
  Effect.sync(() => {
    const [darwinArm64] = targets

    expect(Manifest.platformManifest({ pkg: rootPackage, target: darwinArm64 })).toEqual({
      name: "@markvella/efftui-darwin-arm64",
      version: Version.make("0.2.0"),
      description: "efftui binary for darwin-arm64. Install @markvella/efftui instead.",
      license: "MIT",
      repository: { type: "git", url: "git+https://github.com/mark-vella/efftui.git" },
      os: ["darwin"],
      cpu: ["arm64"],
      files: ["bin", "LICENSE", "THIRD-PARTY-NOTICES.txt", "licenses"],
      publishConfig: { access: "public" },
    })
  }),
)

const launcherManifestText = Function.pipe(
  `
|{
|  "name": "@markvella/efftui",
|  "version": "0.2.0",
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
|    "@markvella/efftui-darwin-arm64": "0.2.0",
|    "@markvella/efftui-linux-arm64": "0.2.0",
|    "@markvella/efftui-linux-x64": "0.2.0"
|  },
|  "publishConfig": {
|    "access": "public"
|  }
|}
`,
  String.stripMargin,
  String.trimStart,
)

it.effect("the launcher package names every platform package at its own version", () =>
  Effect.gen(function* () {
    const json = yield* Manifest.manifestJson(Manifest.launcherManifest(rootPackage))

    expect(json).toBe(launcherManifestText)
  }),
)
