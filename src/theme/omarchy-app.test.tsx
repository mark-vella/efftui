import { describe, expect, setDefaultTimeout, test } from "bun:test"
import * as ConfigProvider from "effect/ConfigProvider"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import type * as Scope from "effect/Scope"
import { act } from "react"

import { appLayer } from "@efftui/app/runtime.ts"
import { terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import {
  colorsOf,
  frameShowing,
  letTimePass,
  press,
  pressEach,
  pressLeader,
  startSession,
} from "@efftui/testing/app-session.ts"
import { onDisk, temporaryDirectory } from "@efftui/testing/disk.ts"
import { rgbToHex, RGBA } from "@opentui/core"
import type { TestRendererSetup } from "@opentui/core/testing"

import { builtInThemes } from "./catalog.ts"

Duration.seconds(15).pipe(Duration.toMillis, setDefaultTimeout)

type Home = {
  readonly scope: Scope.Closeable
  readonly path: string
}

const showOmarchyTheme = (home: Home, name: string) =>
  onDisk(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const current = `${home.path}/.local/state/omarchy/current`

      yield* fs.makeDirectory(`${current}/next-theme`, { recursive: true })
      yield* fs.writeFileString(`${current}/next-theme/colors.toml`, `background = "#000000"`)
      yield* fs.remove(`${current}/theme`, { recursive: true, force: true })
      yield* fs.rename(`${current}/next-theme`, `${current}/theme`)
      yield* fs.writeFileString(`${current}/theme.name`, `${name}\n`)
    }),
  )

const homeConfiguredFor = (theme: string): Promise<Home> =>
  temporaryDirectory({ ".config/efftui/config.json": `{ "theme": "${theme}" }` })

const appIn = (home: Home) =>
  Ref.makeUnsafe<ReadonlyArray<string>>([]).pipe(
    terminalRecordingLayer,
    appLayer,
    Layer.provideMerge(
      ConfigProvider.layer(
        ConfigProvider.fromUnknown({
          HOME: home.path,
          XDG_CONFIG_HOME: `${home.path}/.config`,
          XDG_STATE_HOME: `${home.path}/.local/state`,
        }),
      ),
    ),
  )

const startIn = (home: Home) => startSession(appIn(home), { scope: home.scope, height: 40 })

const appBackground = (setup: TestRendererSetup) => {
  const colors = colorsOf(setup, "Server stopped")

  return colors === undefined ? undefined : rgbToHex(RGBA.fromInts(...colors.bg))
}

const backgroundOnceRepainted = async (
  setup: TestRendererSetup,
  expected: string,
  deadline = DateTime.addDuration(DateTime.nowUnsafe(), Duration.seconds(3)),
): Promise<string | undefined> => {
  const background = appBackground(setup)

  if (background === expected || DateTime.isPastUnsafe(deadline)) {
    return background
  }

  await letTimePass(Duration.millis(20))
  await act(() => setup.renderOnce())

  return backgroundOnceRepainted(setup, expected, deadline)
}

const openPicker = async (setup: TestRendererSetup) => {
  await pressLeader(setup)
  await press(setup, "t")

  return frameShowing(setup, "╭─ Themes ")
}

const listedRows = (frame: string) =>
  frame.split("\n").flatMap((line) => {
    const row = / │ [▸ ] (\S.*?)(?: {2}current)? +│/.exec(line)

    return row === null ? [] : [row[1]]
  })

describe("Follow Omarchy", () => {
  test("with Omarchy, the picker lists Omarchy's current theme first, and choosing it paints that theme", async () => {
    const home = await homeConfiguredFor("tokyo-night")

    await showOmarchyTheme(home, "kanagawa")

    const setup = await startIn(home)

    expect(appBackground(setup)).toBe(builtInThemes["tokyo-night"].palette.background)

    const frame = await openPicker(setup)

    expect(listedRows(frame).slice(0, 3)).toEqual(["Omarchy (Kanagawa)", "Catppuccin", "Catppuccin Latte"])

    await pressEach(setup, "omarchy")

    await press(setup, "RETURN")

    expect(appBackground(setup)).toBe(builtInThemes.kanagawa.palette.background)
  })

  test("without Omarchy, the picker has no Omarchy entry and a configured omarchy paints the default theme", async () => {
    const home = await homeConfiguredFor("omarchy")
    const setup = await startIn(home)

    expect(appBackground(setup)).toBe(builtInThemes["tokyo-night"].palette.background)

    const frame = await openPicker(setup)

    expect(listedRows(frame).slice(0, 2)).toEqual(["Catppuccin", "Catppuccin Latte"])
    expect(frame).not.toContain("Omarchy")
  })

  test("when Omarchy switches theme while the app runs, the app repaints and the picker names the new theme", async () => {
    const home = await homeConfiguredFor("omarchy")

    await showOmarchyTheme(home, "kanagawa")

    const setup = await startIn(home)

    expect(appBackground(setup)).toBe(builtInThemes.kanagawa.palette.background)

    await showOmarchyTheme(home, "nord")

    expect(await backgroundOnceRepainted(setup, builtInThemes.nord.palette.background)).toBe(
      builtInThemes.nord.palette.background,
    )

    const frame = await openPicker(setup)

    expect(listedRows(frame)[0]).toBe("Omarchy (Nord)")
    expect(frame).toContain("│ ▸ Omarchy (Nord)  current ")
  })
})
