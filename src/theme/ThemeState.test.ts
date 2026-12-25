import { describe, expect } from "bun:test"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"

import { BunServices } from "@effect/platform-bun"
import { appConfigTestLayer } from "@efftui/testing/app-layer.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { withLogLines } from "@efftui/testing/log-lines.ts"

import { ThemeState, themeStateLayer } from "./ThemeState.ts"
import type { ThemeId } from "./catalog.ts"
import { ThemeNotSaved } from "./error.ts"

const themeStateIn = (environment: Record<string, string>, configured: ThemeId) =>
  ThemeState.pipe(
    Effect.provide(
      themeStateLayer.pipe(
        Layer.provide(appConfigTestLayer({ theme: configured })),
        Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromUnknown(environment))),
      ),
    ),
  )

const it = testEffect(BunServices.layer)

const tempStateHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const stateHome = yield* fs.makeTempDirectoryScoped()

  return { stateHome, stateFile: `${stateHome}/efftui/state.json` }
})

const writeStateFile = Effect.fnUntraced(function* (stateHome: string, contents: string) {
  const fs = yield* FileSystem.FileSystem

  yield* fs.makeDirectory(`${stateHome}/efftui`)
  yield* fs.writeFileString(`${stateHome}/efftui/state.json`, contents)
})

describe("ThemeState", () => {
  it.live("a saved theme wins over the config file's theme", () =>
    Effect.gen(function* () {
      const { stateHome } = yield* tempStateHome

      yield* writeStateFile(stateHome, `{"theme":"nord"}`)

      const state = yield* themeStateIn({ XDG_STATE_HOME: stateHome }, "github-light")

      expect(state.initial).toBe("nord")
    }),
  )

  it.live("with no state file, the initial theme is the config file's and nothing is logged", () =>
    Effect.gen(function* () {
      const { stateHome } = yield* tempStateHome
      const { result, lines } = yield* withLogLines(themeStateIn({ XDG_STATE_HOME: stateHome }, "github-light"))

      expect(result.initial).toBe("github-light")
      expect(lines).toEqual([])
    }),
  )

  it.live("a state file naming a theme this version does not know is ignored with a warning", () =>
    Effect.gen(function* () {
      const { stateHome, stateFile } = yield* tempStateHome

      yield* writeStateFile(stateHome, `{"theme":"solarized"}`)

      const { result, lines } = yield* withLogLines(themeStateIn({ XDG_STATE_HOME: stateHome }, "github-light"))

      expect(result.initial).toBe("github-light")
      expect(lines).toEqual([
        expect.stringMatching(
          new RegExp(
            `^level=WARN message="Could not load the saved theme; using the configured theme. Check that the file is readable and contains a supported theme ID." cause=.* theme.file=${stateFile}$`,
          ),
        ),
      ])
    }),
  )

  it.live("a saved theme is the next run's initial theme, and saving it twice leaves the same file", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { stateHome, stateFile } = yield* tempStateHome
      const first = yield* themeStateIn({ XDG_STATE_HOME: stateHome }, "tokyo-night")

      yield* first.save("gruvbox")
      yield* first.save("gruvbox")

      const contents = yield* fs.readFileString(stateFile)
      const next = yield* themeStateIn({ XDG_STATE_HOME: stateHome }, "tokyo-night")

      expect(contents).toBe(`{"theme":"gruvbox"}`)
      expect(next.initial).toBe("gruvbox")
    }),
  )

  it.live("a saved omarchy is the next run's initial theme", () =>
    Effect.gen(function* () {
      const { stateHome } = yield* tempStateHome

      yield* writeStateFile(stateHome, `{"theme":"omarchy"}`)

      const state = yield* themeStateIn({ XDG_STATE_HOME: stateHome }, "github-light")

      expect(state.initial).toBe("omarchy")
    }),
  )

  it.effect("with no state directory, the initial theme is the config file's and saving fails with ThemeNotSaved", () =>
    Effect.gen(function* () {
      const state = yield* themeStateIn({}, "kanagawa")
      const error = yield* Effect.flip(state.save("nord"))

      expect(state.initial).toBe("kanagawa")
      expect(error).toBeInstanceOf(ThemeNotSaved)
      expect(error.reason).toBe(
        "neither XDG_STATE_HOME nor HOME is set. Set one before starting efftui to save theme choices",
      )
    }),
  )
})
