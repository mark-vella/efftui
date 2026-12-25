import { describe, expect, setDefaultTimeout, test } from "bun:test"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Duration from "effect/Duration"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Ref from "effect/Ref"
import type * as Scope from "effect/Scope"

import { appLayer } from "@efftui/app/runtime.ts"
import { terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import {
  closeSession,
  colorsOf,
  frameShowing,
  noticeRow,
  press,
  pressLeader,
  startSession,
} from "@efftui/testing/app-session.ts"
import { onDisk, readOnceWritten, temporaryDirectory } from "@efftui/testing/disk.ts"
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
  const { path: home, scope } = await temporaryDirectory(stateHome === "file" ? { ...config, state: "" } : config)

  return {
    scope,
    environment: { XDG_CONFIG_HOME: `${home}/config`, XDG_STATE_HOME: `${home}/state` },
    stateFile: `${home}/state/efftui/state.json`,
  }
}

const appIn = ({ environment }: Home) =>
  Ref.makeUnsafe<ReadonlyArray<string>>([]).pipe(
    terminalRecordingLayer,
    appLayer,
    Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromUnknown(environment))),
  )

const chooseTheNextTheme = async (setup: TestRendererSetup) => {
  await pressLeader(setup)
  await press(setup, "t")
  await frameShowing(setup, "╭─ Themes ")
  await press(setup, "ARROW_DOWN")
  await press(setup, "RETURN")
}

const keepTheThemeInUse = async (setup: TestRendererSetup) => {
  await pressLeader(setup)
  await press(setup, "t")
  await frameShowing(setup, "╭─ Themes ")
  await press(setup, "RETURN")
}

const exportTheSession = async (setup: TestRendererSetup) => {
  await pressLeader(setup)
  await press(setup, "e")
  await frameShowing(setup, "Exported ")
}

const exists = (file: string) => onDisk(FileSystem.FileSystem.use((fs) => fs.exists(file)))

const appBackground = (setup: TestRendererSetup) => {
  const colors = colorsOf(setup, "Server stopped")

  return colors === undefined ? undefined : rgbToHex(RGBA.fromInts(...colors.bg))
}

describe("the theme chosen in the picker", () => {
  test("is saved to the state file, and the next run starts in it even though the config file names another", async () => {
    const home = await homeConfiguredFor("github-light", "directory")
    const first = await startSession(appIn(home))

    expect(appBackground(first)).toBe(builtInThemes["github-light"].palette.background)

    await chooseTheNextTheme(first)

    expect(await readOnceWritten(home.stateFile)).toBe(`{"theme":"gruvbox"}`)
    expect(noticeRow(first)).not.toContain("Could not save")

    await closeSession()

    const next = await startSession(appIn(home), { scope: home.scope })

    expect(appBackground(next)).toBe(builtInThemes.gruvbox.palette.background)
  })

  test("is not saved when it is the theme already in use, so the config file's theme is not pinned", async () => {
    const home = await homeConfiguredFor("github-light", "directory")
    const setup = await startSession(appIn(home), { scope: home.scope })

    await keepTheThemeInUse(setup)
    await exportTheSession(setup)

    expect(await exists(home.stateFile)).toBe(false)

    await chooseTheNextTheme(setup)

    expect(await readOnceWritten(home.stateFile)).toBe(`{"theme":"gruvbox"}`)
  })

  test("that cannot be saved still paints the app, and the notice line says why it was not saved", async () => {
    const home = await homeConfiguredFor("github-light", "file")
    const setup = await startSession(appIn(home), { scope: home.scope })

    await chooseTheNextTheme(setup)
    await frameShowing(setup, "Theme active; not saved: ")

    expect(appBackground(setup)).toBe(builtInThemes.gruvbox.palette.background)
    expect(noticeRow(setup)?.trim()).toMatch(
      /^Theme active; not saved: could not write \/.+\/state\/efftui\/state\.json\. Check file and directory access\.$/,
    )
  })
})
