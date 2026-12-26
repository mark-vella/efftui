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
import { CheckFailed, TagMismatch } from "./error.ts"

const it = testEffect(releaseServices)

const checkIn = (root: string, tag: Option.Option<string>) =>
  Release.use((release) => release.check({ tag })).pipe(
    Effect.provide(releaseLayer(root).pipe(Layer.provide([Layer.mock(Git)({}), Layer.mock(GitHub)({})]))),
  )

const scripts = ["gate", "perf:cpu"]

const recordingCheckout = Effect.fnUntraced(function* (failing: Option.Option<string>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const layout = yield* stubCheckout("9.9.9")
  const log = path.join(layout.root, "checks.log")
  const manifest = JSON.parse(yield* fs.readFileString(layout.packageJson))

  const record = (script: string) =>
    `printf '%s %s %s %s %s\\n' ${script} "$HOME" "$XDG_CONFIG_HOME" "$XDG_STATE_HOME" "$XDG_CACHE_HOME" >> '${log}'${
      Option.contains(failing, script) ? "; exit 1" : ""
    }`

  yield* fs.writeFileString(
    layout.packageJson,
    JSON.stringify({ ...manifest, scripts: Object.fromEntries(scripts.map((script) => [script, record(script)])) }),
  )

  const recorded = fs.readFileString(log).pipe(
    Effect.map((text) =>
      text
        .trimEnd()
        .split("\n")
        .map((line) => {
          const [script = "", home = "", ...xdg] = line.split(" ")

          return { script, home, xdg }
        }),
    ),
  )

  return { root: layout.root, log, recorded }
})

describe("release check", () => {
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

        expect(recorded.map(({ script }) => script)).toEqual(["gate", "perf:cpu"])
        expect(home).not.toBe("")
        expect(home).not.toBe(process.env.HOME ?? "")

        for (const { home: recordedHome, xdg } of recorded) {
          expect(recordedHome).toBe(home)
          expect(xdg.length).toBe(3)
          expect(xdg.every((directory) => directory.startsWith(`${home}/`))).toBe(true)
        }

        expect(yield* fs.exists(home)).toBe(false)
      }),
    30_000,
  )

  it.live(
    "stops at the first failing check and names it",
    () =>
      Effect.gen(function* () {
        const checkout = yield* recordingCheckout(Option.some("gate"))

        const error = yield* checkIn(checkout.root, Option.none()).pipe(Effect.flip)

        expect(error).toEqual(CheckFailed.make({ check: "gate", exitCode: 1 }))
        expect((yield* checkout.recorded).map(({ script }) => script)).toEqual(["gate"])
      }),
    30_000,
  )

  it.live("a tag for another version fails before any check runs", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const checkout = yield* recordingCheckout(Option.none())

      const error = yield* checkIn(checkout.root, Option.some("v0.0.1")).pipe(Effect.flip)

      expect(error).toEqual(TagMismatch.make({ tag: "v0.0.1", version: "9.9.9" }))
      expect(yield* fs.exists(checkout.log)).toBe(false)
    }),
  )
})
