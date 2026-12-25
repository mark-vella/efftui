import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"

import { BunServices } from "@effect/platform-bun"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { AmbiguousSource, UnreadableInput } from "./error.ts"
import { dependencyTargets, npmRoots } from "./inventory.ts"
import type { Evaluated } from "./inventory.ts"

const it = testEffect(BunServices.layer)

const zstd = { name: "zstd", source: { kind: "github-archive", repo: "facebook/zstd", commit: "f8745da6" } } as const

const sqlite = { name: "sqlite", source: { kind: "in-tree", path: "src/sqlite" } } as const

const webkit = (platform: string) =>
  ({
    name: "WebKit",
    source: {
      kind: "prebuilt",
      url: `https://github.com/oven-sh/WebKit/releases/download/autobuild-2e2aa229/bun-webkit-${platform}.tar.gz`,
      identity: "2e2aa229",
    },
  }) as const

const brotli = (commit: string) =>
  ({ name: "brotli", source: { kind: "github-archive", repo: "google/brotli", commit } }) as const

const codegen = `
  const rootInstall = emitPackageInstall(n, cfg, cfg.cwd);
function emitBunError({ n, cfg, sources, o, dirStamp }: Ctx): void {
  const sourceDir = resolve(cfg.cwd, "packages", "bun-error");
  const installStamp = emitPackageInstall(n, cfg, sourceDir);
}
function emitNodeFallbacks({ n, cfg, sources, o, dirStamp }: Ctx): void {
  const sourceDir = resolve(cfg.cwd, "src", "node-fallbacks");
  const installStamp = emitPackageInstall(n, cfg, sourceDir);
}
`

describe("Bun runtime third-party inventory", () => {
  it.effect("group each dependency's targets, keeping one prebuilt download per pin", () =>
    Effect.gen(function* () {
      const evaluated: Evaluated = [
        { target: "darwin-arm64", dependencies: [zstd, webkit("macos-arm64")] },
        { target: "linux-arm64", dependencies: [zstd, webkit("linux-arm64"), sqlite] },
        { target: "linux-x64", dependencies: [zstd, webkit("linux-amd64"), sqlite] },
      ]

      const grouped = yield* dependencyTargets(evaluated)

      expect(Array.map(grouped, ([dependency, targets]) => [dependency.name, targets])).toEqual([
        ["zstd", ["darwin-arm64", "linux-arm64", "linux-x64"]],
        ["WebKit", ["darwin-arm64", "linux-arm64", "linux-x64"]],
        ["sqlite", ["linux-arm64", "linux-x64"]],
      ])
    }),
  )

  it.effect("refuse a dependency whose pin differs between targets", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        dependencyTargets([
          { target: "darwin-arm64", dependencies: [brotli("v1.1.0")] },
          { target: "linux-x64", dependencies: [brotli("ed738e84")] },
        ]),
      )

      expect(error).toBeInstanceOf(AmbiguousSource)
      expect([error.dependencyOrRepository, error.sources]).toEqual([
        "brotli",
        ["brotli google/brotli@v1.1.0", "brotli google/brotli@ed738e84"],
      ])
    }),
  )

  it.effect("refuse one GitHub repository pinned at two commits under two names", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        dependencyTargets([
          {
            target: "linux-x64",
            dependencies: [
              { name: "lolhtml", source: { kind: "github-archive", repo: "oven-sh/lol-html", commit: "725ce499" } },
              { name: "lol-html", source: { kind: "github-archive", repo: "oven-sh/lol-html", commit: "0000beef" } },
            ],
          },
        ]),
      )

      expect([error.dependencyOrRepository, error.sources]).toEqual([
        "oven-sh/lol-html",
        ["lolhtml oven-sh/lol-html@725ce499", "lol-html oven-sh/lol-html@0000beef"],
      ])
    }),
  )

  it.effect("refuse one GitHub repository under two names at one commit", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        dependencyTargets([
          {
            target: "linux-x64",
            dependencies: [
              { name: "lolhtml", source: { kind: "github-archive", repo: "oven-sh/lol-html", commit: "725ce499" } },
              { name: "lol-html", source: { kind: "github-archive", repo: "oven-sh/lol-html", commit: "725ce499" } },
            ],
          },
        ]),
      )

      expect(error).toBeInstanceOf(AmbiguousSource)
      expect([error.dependencyOrRepository, error.sources]).toEqual([
        "oven-sh/lol-html",
        ["lolhtml oven-sh/lol-html@725ce499", "lol-html oven-sh/lol-html@725ce499"],
      ])
    }),
  )

  it.effect("read the package directories Bun's codegen installs and bundles", () =>
    Effect.gen(function* () {
      const roots = yield* npmRoots(codegen)

      expect(roots).toEqual(["packages/bun-error", "src/node-fallbacks"])
    }),
  )

  it.effect("refuse a codegen.ts that installs a package directory the generator cannot read", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        npmRoots(
          `${codegen}\n  const installStamp = emitPackageInstall(n, cfg, resolve(cfg.cwd, "packages", "bun-overlay"));`,
        ),
      )

      expect(error).toBeInstanceOf(UnreadableInput)
      expect(error.input).toBe("scripts/build/codegen.ts")
    }),
  )
})
