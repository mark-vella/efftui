import { expect, setDefaultTimeout, test } from "bun:test"
import * as Array from "effect/Array"
import * as ConfigProvider from "effect/ConfigProvider"
import * as DateTime from "effect/DateTime"
import * as Deferred from "effect/Deferred"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as String from "effect/String"

import { mountApp } from "@efftui/app/mount.ts"
import { appLayer } from "@efftui/app/runtime.ts"
import { terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import { appConfigTestLayer, appLayerWith } from "@efftui/testing/app-layer.ts"
import * as AppSession from "@efftui/testing/app-session.ts"
import { onDisk, temporaryDirectory } from "@efftui/testing/disk.ts"
import { rgbToHex, RGBA } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import type { TestRendererSetup } from "@opentui/core/testing"

import { OmarchyTheme } from "./OmarchyTheme.ts"
import type { OmarchyCurrent } from "./OmarchyTheme.ts"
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

const startIn = (home: Home) => AppSession.startSession(appIn(home), { scope: home.scope, height: 40 })

const appBackground = (setup: TestRendererSetup) => {
  const colors = AppSession.colorsOf(setup, "Server stopped")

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

  await AppSession.letTimePass(Duration.millis(20))
  await setup.renderOnce()

  return backgroundOnceRepainted(setup, expected, deadline)
}

const openPicker = async (setup: TestRendererSetup) => {
  await AppSession.pressLeader(setup)
  await AppSession.press(setup, "t")

  return AppSession.frameShowing(setup, "╭─ Themes ")
}

const listedRows = (frame: string) =>
  Function.pipe(
    frame,
    String.split("\n"),
    Array.map((line) => Option.fromNullishOr(/ │ [▸ ] (\S.*?)(?: {2}current)? +│/.exec(line)?.[1])),
    Array.getSomes,
  )

test("with Omarchy, the picker lists Omarchy's current theme first, and choosing it paints that theme", async () => {
  const home = await homeConfiguredFor("tokyo-night")

  await showOmarchyTheme(home, "kanagawa")

  const setup = await startIn(home)

  expect(appBackground(setup)).toBe(builtInThemes["tokyo-night"].palette.background)

  const frame = await openPicker(setup)

  expect(Array.take(listedRows(frame), 3)).toEqual(["Omarchy (Kanagawa)", "Catppuccin", "Catppuccin Latte"])

  await AppSession.pressEach(setup, "omarchy")

  await AppSession.press(setup, "RETURN")

  expect(appBackground(setup)).toBe(builtInThemes.kanagawa.palette.background)
})

test("without Omarchy, the picker has no Omarchy entry and a configured omarchy paints the default theme", async () => {
  const home = await homeConfiguredFor("omarchy")
  const setup = await startIn(home)

  expect(appBackground(setup)).toBe(builtInThemes["tokyo-night"].palette.background)

  const frame = await openPicker(setup)

  expect(Array.take(listedRows(frame), 2)).toEqual(["Catppuccin", "Catppuccin Latte"])
  expect(frame).not.toContain("Omarchy")
})

test("nothing is drawn until Omarchy has named its theme, and the first frame has that theme", async () => {
  const scope = Scope.makeUnsafe()
  const asked = Deferred.makeUnsafe<void>()
  const named = Deferred.makeUnsafe<OmarchyCurrent>()

  const current = Deferred.succeed(asked, undefined).pipe(
    Effect.andThen(Deferred.await(named)),
    Effect.asSome,
    Stream.fromEffect,
  )

  const app = Layer.succeed(OmarchyTheme, OmarchyTheme.of({ current })).pipe(
    Layer.provideMerge(appLayerWith(appConfigTestLayer({ server: { port: 0 }, theme: "omarchy" }))),
  )

  const setup = await createTestRenderer({ width: 140, height: 24 })

  try {
    const mounting = AppSession.inScope(scope, mountApp(setup.renderer, app))

    await AppSession.inScope(scope, Deferred.await(asked))

    const before = await AppSession.nextFrame(setup)

    await AppSession.inScope(scope, Deferred.succeed(named, { title: "Nord", palette: builtInThemes.nord.palette }))
    await mounting
    await AppSession.frameShowing(setup, "Server stopped")

    expect([before.trim(), appBackground(setup)]).toEqual(["", builtInThemes.nord.palette.background])
  } finally {
    await AppSession.closeScope(scope)
    setup.renderer.destroy()
  }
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
