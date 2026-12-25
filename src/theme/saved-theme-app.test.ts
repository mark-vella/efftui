import { expect, setDefaultTimeout, test } from "bun:test"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Duration from "effect/Duration"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import type * as Scope from "effect/Scope"

import { appLayer } from "@efftui/app/runtime.ts"
import { terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import * as AppSession from "@efftui/testing/app-session.ts"
import * as Disk from "@efftui/testing/disk.ts"
import { rgbToHex, RGBA } from "@opentui/core"
import type { TestRendererSetup } from "@opentui/core/testing"

import { builtInThemes } from "./catalog.ts"

Duration.seconds(15).pipe(Duration.toMillis, setDefaultTimeout)

type Home = {
  readonly scope: Scope.Closeable
  readonly environment: Record<string, string>
  readonly stateFile: string
}

const homeConfiguredFor = async (theme: string, stateHome: "directory" | "file"): Promise<Home> => {
  const config = { "config/efftui/config.json": `{ "theme": "${theme}" }` }
  const { path: home, scope } = await Disk.temporaryDirectory(stateHome === "file" ? { ...config, state: "" } : config)

  return {
    scope,
    environment: { XDG_CONFIG_HOME: `${home}/config`, XDG_STATE_HOME: `${home}/state` },
    stateFile: `${home}/state/efftui/state.json`,
  }
}

const appIn = (home: Home) =>
  Ref.makeUnsafe<ReadonlyArray<string>>([]).pipe(
    terminalRecordingLayer,
    appLayer,
    Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromUnknown(home.environment))),
  )

const chooseTheNextTheme = async (setup: TestRendererSetup) => {
  await AppSession.pressLeader(setup)
  await AppSession.press(setup, "t")
  await AppSession.frameShowing(setup, "╭─ Themes ")
  await AppSession.press(setup, "ARROW_DOWN")
  await AppSession.press(setup, "RETURN")
}

const keepTheThemeInUse = async (setup: TestRendererSetup) => {
  await AppSession.pressLeader(setup)
  await AppSession.press(setup, "t")
  await AppSession.frameShowing(setup, "╭─ Themes ")
  await AppSession.press(setup, "RETURN")
}

const exportTheSession = async (setup: TestRendererSetup) => {
  await AppSession.pressLeader(setup)
  await AppSession.press(setup, "e")
  await AppSession.frameShowing(setup, "Exported ")
}

const exists = (file: string) => Disk.onDisk(FileSystem.FileSystem.use((fs) => fs.exists(file)))

const appBackground = (setup: TestRendererSetup) => {
  const colors = AppSession.colorsOf(setup, "Server stopped")

  return colors === undefined ? undefined : rgbToHex(RGBA.fromInts(...colors.bg))
}

test("a theme chosen in the picker is saved to the state file, and the next run starts in it even though the config file names another", async () => {
  const home = await homeConfiguredFor("github-light", "directory")
  const first = await AppSession.startSession(appIn(home))

  expect(appBackground(first)).toBe(builtInThemes["github-light"].palette.background)

  await chooseTheNextTheme(first)

  expect(await Disk.readOnceWritten(home.stateFile)).toBe(`{"theme":"gruvbox"}`)
  expect(AppSession.noticeRow(first)).not.toContain("Could not save")

  await AppSession.closeSession()

  const next = await AppSession.startSession(appIn(home), { scope: home.scope })

  expect(appBackground(next)).toBe(builtInThemes.gruvbox.palette.background)
})

test("a theme chosen in the picker is not saved when it is the theme already in use, so the config file's theme is not pinned", async () => {
  const home = await homeConfiguredFor("github-light", "directory")
  const setup = await AppSession.startSession(appIn(home), { scope: home.scope })

  await keepTheThemeInUse(setup)
  await exportTheSession(setup)

  expect(await exists(home.stateFile)).toBe(false)

  await chooseTheNextTheme(setup)

  expect(await Disk.readOnceWritten(home.stateFile)).toBe(`{"theme":"gruvbox"}`)
})

test("a theme chosen in the picker that cannot be saved still paints the app, and the notice line says why it was not saved", async () => {
  const home = await homeConfiguredFor("github-light", "file")
  const setup = await AppSession.startSession(appIn(home), { scope: home.scope })

  await chooseTheNextTheme(setup)
  await AppSession.frameShowing(setup, "Theme active; not saved: ")

  expect(appBackground(setup)).toBe(builtInThemes.gruvbox.palette.background)
  expect(AppSession.noticeRow(setup)?.trim()).toMatch(
    /^Theme active; not saved: could not write \/.+\/state\/efftui\/state\.json\. Check file and directory access\.$/,
  )
})
