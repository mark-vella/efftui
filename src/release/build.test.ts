import { describe, expect } from "bun:test"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Path from "effect/Path"

import { Git } from "@efftui/release/git/Git.ts"
import { GitHub } from "@efftui/release/github/GitHub.ts"
import { releaseServices } from "@efftui/release/testing/release-services.ts"
import { stubCheckout } from "@efftui/release/testing/stub-binary.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { Release, releaseLayer } from "./Release.ts"
import { TagMismatch } from "./error.ts"
import { currentHost } from "./stage.ts"

const it = testEffect(releaseServices)

const buildIn = (root: string, tag: Option.Option<string>) =>
  Release.use((release) => release.build({ tag })).pipe(
    Effect.provide(releaseLayer(root).pipe(Layer.provide([Layer.mock(Git)({}), Layer.mock(GitHub)({})]))),
  )

describe("release build", () => {
  it.live("a tag for another version fails, and leaves the previous build and the checkout as they were", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const layout = yield* stubCheckout("9.9.9")
      const host = yield* currentHost

      yield* fs.makeDirectory(layout.binaryDirectory(host), { recursive: true })
      yield* fs.writeFileString(layout.binary(host), "the previous build")

      const error = yield* buildIn(layout.root, Option.some("v0.0.1")).pipe(Effect.flip)

      const entries = yield* fs.readDirectory(layout.root, { recursive: true })
      const binary = yield* fs.readFileString(layout.binary(host))

      expect(error).toEqual(TagMismatch.make({ tag: "v0.0.1", version: "9.9.9" }))
      expect(entries.toSorted()).toEqual([
        "LICENSE",
        "README.md",
        "dist",
        path.join("dist", "release"),
        path.join("dist", "release", host.id),
        path.join("dist", "release", host.id, "efftui"),
        "licenses",
        path.join("licenses", "bun"),
        path.join("licenses", "bun", "LICENSE"),
        path.join("licenses", "bun", "vendor"),
        path.join("licenses", "bun", "vendor", "zlib"),
        path.join("licenses", "bun", "vendor", "zlib", "LICENSE"),
        path.join("licenses", "effectrc"),
        path.join("licenses", "effectrc", "LICENSE"),
        "package.json",
        "skills",
        path.join("skills", "efftui"),
        path.join("skills", "efftui", "SKILL.md"),
        "src",
        path.join("src", "release"),
        path.join("src", "release", "launcher"),
        path.join("src", "release", "launcher", "efftui.ts"),
      ])
      expect(binary).toBe("the previous build")
    }),
  )
})
