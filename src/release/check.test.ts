import { expect } from "bun:test"
import * as Array from "effect/Array"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import * as String from "effect/String"

import { Git } from "@efftui/release/git/Git.ts"
import { GitHub } from "@efftui/release/github/GitHub.ts"
import { releaseServices } from "@efftui/release/testing/release-services.ts"
import { stubCheckout } from "@efftui/release/testing/stub-binary.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { Release, releaseLayer } from "./Release.ts"
import { CheckFailed, TagMismatch } from "./error.ts"

const it = testEffect(releaseServices)

const checkIn = (root: string, maybeTag: Option.Option<string>) =>
  Release.use((release) => release.check({ tag: maybeTag })).pipe(
    Effect.provide(releaseLayer(root).pipe(Layer.provide([Layer.mock(Git)({}), Layer.mock(GitHub)({})]))),
  )

const PackageJson = Schema.fromJsonString(Schema.JsonObject)

const decodePackageJson = Schema.decodeEffect(PackageJson)

const encodePackageJson = Schema.encodeEffect(PackageJson)

const scripts = ["gate", "perf:cpu"]

const recordingCheckout = Effect.fnUntraced(function* (maybeFailing: Option.Option<string>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const layout = yield* stubCheckout("9.9.9")
  const log = path.join(layout.root, "checks.log")
  const manifest = yield* fs.readFileString(layout.packageJson).pipe(Effect.flatMap(decodePackageJson))

  const record = (script: string) =>
    `printf '%s %s %s %s %s\\n' ${script} "$HOME" "$XDG_CONFIG_HOME" "$XDG_STATE_HOME" "$XDG_CACHE_HOME" >> '${log}'${
      Option.contains(maybeFailing, script) ? "; exit 1" : ""
    }`

  const recording = yield* encodePackageJson({
    ...manifest,
    scripts: Record.fromIterableWith(scripts, (script) => [script, record(script)]),
  })

  yield* fs.writeFileString(layout.packageJson, recording)

  const recorded = fs.readFileString(log).pipe(
    Effect.map((text) =>
      Function.pipe(
        text,
        String.trimEnd,
        String.split("\n"),
        Array.map((line) => {
          const [script, home = "", ...xdg] = String.split(line, " ")

          return { script, home, xdg }
        }),
      ),
    ),
  )

  return { root: layout.root, log, recorded }
})

it.live(
  "runs gate and perf:cpu in order, in one temporary HOME that is gone afterwards",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const checkout = yield* recordingCheckout(Option.none())

      yield* checkIn(checkout.root, Option.some("v9.9.9"))

      const recorded = yield* checkout.recorded
      const [first] = recorded
      const home = first?.home ?? ""
      const ownHome = yield* Config.String("HOME").pipe(Config.withDefault(""))

      expect(Array.map(recorded, (entry) => entry.script)).toEqual(["gate", "perf:cpu"])
      expect(home).not.toBe("")
      expect(home).not.toBe(ownHome)

      for (const { home: recordedHome, xdg } of recorded) {
        expect(recordedHome).toBe(home)
        expect(xdg.length).toBe(3)
        expect(Array.every(xdg, (directory) => directory.startsWith(`${home}/`))).toBe(true)
      }

      const homeExists = yield* fs.exists(home)

      expect(homeExists).toBe(false)
    }),
  30_000,
)

it.live(
  "stops at the first failing check and names it",
  () =>
    Effect.gen(function* () {
      const checkout = yield* recordingCheckout(Option.some("gate"))

      const error = yield* checkIn(checkout.root, Option.none()).pipe(Effect.flip)

      const recorded = yield* checkout.recorded

      expect(error).toEqual(CheckFailed.make({ check: "gate", exitCode: 1 }))
      expect(Array.map(recorded, (entry) => entry.script)).toEqual(["gate"])
    }),
  30_000,
)

it.live("a tag for another version fails before any check runs", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const checkout = yield* recordingCheckout(Option.none())

    const error = yield* checkIn(checkout.root, Option.some("v0.0.1")).pipe(Effect.flip)

    const logExists = yield* fs.exists(checkout.log)

    expect(error).toEqual(TagMismatch.make({ tag: "v0.0.1", version: "9.9.9" }))
    expect(logExists).toBe(false)
  }),
)
