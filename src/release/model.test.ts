import { expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"

import { it } from "@efftui/testing/effect-test.ts"

import { InvalidTag, TagMismatch } from "./error.ts"
import * as Model from "./model.ts"

const rootPackage = (version: string): Model.RootPackage => ({
  name: "@markvella/efftui",
  version: Model.Version.make(version),
  description: "A terminal UI for Effect Dev Tools",
  license: "MIT",
  repository: { type: "git", url: "git+https://github.com/mark-vella/efftui.git" },
  homepage: "https://github.com/mark-vella/efftui#readme",
  bugs: { url: "https://github.com/mark-vella/efftui/issues" },
})

const accepted = [
  { version: "1.2.3", tag: Option.some("v1.2.3"), expected: ["v1.2.3", "stable", "latest"] },
  { version: "1.2.3-rc.1", tag: Option.some("v1.2.3-rc.1"), expected: ["v1.2.3-rc.1", "prerelease", "next"] },
  { version: "0.2.0", tag: Option.none(), expected: ["v0.2.0", "stable", "latest"] },
]

for (const { version, tag, expected } of accepted) {
  it.effect(`${version} with tag ${Option.getOrElse(tag, () => "none")} is ${Array.join(expected, " ")}`, () =>
    Effect.gen(function* () {
      const release = yield* Model.releaseOf({ pkg: rootPackage(version), tag })

      const observed: ReadonlyArray<string> = [
        Model.releaseTag(release.version),
        release.channel,
        Model.distTag(release.channel),
      ]

      expect(observed).toEqual(expected)
      expect(release.version).toBe(Model.Version.make(version))
    }),
  )
}

it.effect("a tag without the v prefix is not a release tag", () =>
  Effect.gen(function* () {
    const error = yield* Model.releaseOf({ pkg: rootPackage("1.2.3"), tag: Option.some("1.2.3") }).pipe(Effect.flip)

    expect(error).toEqual(InvalidTag.make({ tag: "1.2.3" }))
    expect(error.message).toBe("Tag 1.2.3 is not a release tag; expected v<version>")
  }),
)

it.effect("a tag naming another version does not match package.json", () =>
  Effect.gen(function* () {
    const error = yield* Model.releaseOf({ pkg: rootPackage("1.2.3"), tag: Option.some("v1.2.4") }).pipe(Effect.flip)

    expect(error).toEqual(TagMismatch.make({ tag: "v1.2.4", version: "1.2.3" }))
    expect(error.message).toBe("Tag v1.2.4 does not match package.json version 1.2.3; expected v1.2.3")
  }),
)
