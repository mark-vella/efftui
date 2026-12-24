import { describe, expect } from "bun:test"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import * as Schema from "effect/Schema"
import * as CliOutput from "effect/cli/CliOutput"
import * as Command from "effect/cli/Command"

import { BunServices } from "@effect/platform-bun"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { layer, release } from "./cli.ts"
import { TagMismatch } from "./error.ts"

const it = testEffect(
  Layer.mergeAll(
    BunServices.layer,
    CliOutput.layer(CliOutput.defaultFormatter({ colors: false })),
    ConfigProvider.layer(ConfigProvider.fromUnknown({})),
  ),
)

const PackageVersion = Schema.fromJsonString(Schema.Struct({ version: Schema.String }))

const runRelease = Command.runWith(release, { version: "0" })

describe("release CLI", () => {
  it.live("build builds its services with no GitHub settings and checks --tag against package.json", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const manifest = yield* fs.readFileString(path.resolve("package.json"))
      const { version } = yield* Schema.decodeEffect(PackageVersion)(manifest)

      const error = yield* runRelease(["build", "--tag", "v0.0.1"]).pipe(Effect.provide(layer), Effect.flip)

      expect(error).toEqual(TagMismatch.make({ tag: "v0.0.1", version }))
    }),
  )
})
