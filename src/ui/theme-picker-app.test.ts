import { expect, setDefaultTimeout, test } from "bun:test"
import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as String from "effect/String"

import { appConfigTestLayer, appLayerWith } from "@efftui/testing/app-layer.ts"
import * as AppSession from "@efftui/testing/app-session.ts"
import { builtInThemes } from "@efftui/theme/catalog.ts"
import type { BuiltInThemeId } from "@efftui/theme/catalog.ts"
import { themeEntries } from "@efftui/theme/picker.ts"
import { rgbToHex } from "@opentui/core"
import type { TestRendererSetup } from "@opentui/core/testing"

Duration.seconds(15).pipe(Duration.toMillis, setDefaultTimeout)

const tokyoNightApp = appLayerWith(appConfigTestLayer({ theme: "tokyo-night", server: { port: 0 } }))

const startTokyoNight = (width = 140, height = 24) => AppSession.startSession(tokyoNightApp, { width, height })

const openPicker = async (setup: TestRendererSetup) => {
  await AppSession.pressLeader(setup)
  await AppSession.press(setup, "t")
  await AppSession.frameShowing(setup, "╭─ Themes ")
}

const hexColorsOf = (setup: TestRendererSetup, text: string) =>
  Function.pipe(
    setup.captureSpans().lines,
    Array.flatMap((line) => line.spans),
    Array.findFirst((span) => span.text.includes(text)),
    Option.map((span) => ({ fg: rgbToHex(span.fg), bg: rgbToHex(span.bg) })),
  )

const appBackground = (setup: TestRendererSetup) =>
  Option.map(hexColorsOf(setup, "Server stopped"), (colors) => colors.bg)

const backgroundOf = (theme: BuiltInThemeId) => Option.some(builtInThemes[theme].palette.background)

const listedTitles = (setup: TestRendererSetup) => {
  const frame = setup.captureCharFrame()

  return Option.none().pipe(
    themeEntries,
    Array.map((entry) => entry.title),
    Array.filter((title) => frame.includes(`│ ▸ ${title} `) || frame.includes(`│   ${title} `)),
  )
}

test("ctrl+x t opens the Themes dialog with the current theme highlighted and its keys in the status line", async () => {
  const setup = await startTokyoNight()

  await openPicker(setup)

  const frame = setup.captureCharFrame()

  expect(frame).toContain("│ Filter by name ")
  expect(frame).toContain("│   Solitude ")
  expect(frame).toContain("│ ▸ Tokyo Night  current ")
  expect(frame).toContain("│   VS Code Dark+ ")
  expect(hexColorsOf(setup, "▸ Tokyo Night")).toEqual(
    Option.some({
      fg: builtInThemes["tokyo-night"].palette.primary,
      bg: builtInThemes["tokyo-night"].palette.selection,
    }),
  )
  expect(AppSession.statusRow(setup)).toBe(" esc cancel  enter choose  down/up select")
})

test("the open picker lists more themes when the terminal gets taller and fewer when it gets shorter", async () => {
  const setup = await startTokyoNight(140, 12)

  await openPicker(setup)

  const listed = await AppSession.inOrder([12, 16, 12], async (height) => {
    setup.resize(140, height)
    await AppSession.nextFrame(setup)
    await AppSession.nextFrame(setup)

    return listedTitles(setup).length
  })

  expect(listed).toEqual([5, 9, 5])
})

test("down and up, and ctrl+n and ctrl+p, repaint the whole app in the highlighted theme", async () => {
  const setup = await startTokyoNight()

  await openPicker(setup)

  const trail = await AppSession.inOrder(
    [
      ["ARROW_DOWN", {}],
      ["ARROW_DOWN", {}],
      ["p", { ctrl: true }],
      ["ARROW_UP", {}],
      ["n", { ctrl: true }],
    ] as const,
    async ([key, modifiers]) => {
      await AppSession.press(setup, key, modifiers)

      return appBackground(setup)
    },
  )

  expect(trail).toEqual([
    backgroundOf("vantablack"),
    backgroundOf("vscode-dark-plus"),
    backgroundOf("vantablack"),
    backgroundOf("tokyo-night"),
    backgroundOf("vantablack"),
  ])
  expect(setup.captureCharFrame()).toContain("│ ▸ Vantablack ")
})

test("typing filters the list by title and previews the first match; clearing it previews the opening theme", async () => {
  const setup = await startTokyoNight()

  await openPicker(setup)
  await AppSession.pressEach(setup, "dark")

  expect(listedTitles(setup)).toEqual(["GitHub Dark", "VS Code Dark+"])
  expect(setup.captureCharFrame()).toContain("│ ▸ GitHub Dark ")
  expect(appBackground(setup)).toEqual(backgroundOf("github-dark"))

  await AppSession.pressEach(setup, Array.replicate("BACKSPACE", "dark".length))

  expect(appBackground(setup)).toEqual(backgroundOf("tokyo-night"))
  expect(setup.captureCharFrame()).toContain("│ ▸ Tokyo Night  current ")
})

test("a filter matching nothing says so and keeps the opening theme shown", async () => {
  const setup = await startTokyoNight()

  await openPicker(setup)
  await AppSession.press(setup, "ARROW_DOWN")
  await AppSession.pressEach(setup, "zzz")

  expect(setup.captureCharFrame()).toContain("│   No themes match ")
  expect(listedTitles(setup)).toEqual([])
  expect(setup.captureCharFrame()).not.toContain("│ ▸ ")
  expect(appBackground(setup)).toEqual(backgroundOf("tokyo-night"))
})

test("esc closes the dialog and restores the opening theme", async () => {
  const setup = await startTokyoNight()

  await openPicker(setup)
  await AppSession.press(setup, "ARROW_DOWN")
  await AppSession.press(setup, "ARROW_DOWN")
  await AppSession.press(setup, "ESCAPE")

  expect(setup.captureCharFrame()).not.toContain("╭─ Themes ")
  expect(appBackground(setup)).toEqual(backgroundOf("tokyo-night"))
})

test("enter closes the dialog on the highlighted theme, which the next opening marks as current", async () => {
  const setup = await startTokyoNight()

  await openPicker(setup)
  await AppSession.press(setup, "ARROW_DOWN")
  await AppSession.press(setup, "RETURN")

  expect(setup.captureCharFrame()).not.toContain("╭─ Themes ")
  expect(appBackground(setup)).toEqual(backgroundOf("vantablack"))

  await openPicker(setup)

  expect(setup.captureCharFrame()).toContain("│ ▸ Vantablack  current ")
})

test("at 80 x 24 the dialog fits above the status line and scrolls to keep the highlighted theme in view", async () => {
  const setup = await startTokyoNight(80, 24)

  await openPicker(setup)

  const rows = String.split(setup.captureCharFrame().trimEnd(), "\n")

  expect(rows.findIndex((row) => row.includes("╭─ Themes "))).toBe(1)
  expect(rows.findIndex((row) => row.includes("│ ▸ Tokyo Night  current "))).toBe(17)
  expect(listedTitles(setup)).toEqual([
    "Kanagawa",
    "Last Horizon",
    "Lumon",
    "Lupine",
    "Matte Black",
    "Miasma",
    "Nord",
    "opencode",
    "Osaka Jade",
    "Retro 82",
    "Ristretto",
    "Rose Pine",
    "Solitude",
    "Tokyo Night",
    "Vantablack",
    "VS Code Dark+",
    "White",
  ])
  expect(AppSession.statusRow(setup)).toContain("esc cancel  enter choose")

  await AppSession.pressEach(setup, Array.replicate("ARROW_DOWN", 4))

  expect(setup.captureCharFrame()).toContain("│ ▸ Catppuccin ")
  expect(listedTitles(setup)).toHaveLength(17)
  expect(listedTitles(setup).at(-1)).toBe("Nord")
})
