import { describe, expect, setDefaultTimeout, test } from "bun:test"
import { rgbToHex } from "@opentui/core"
import type { TestRendererSetup } from "@opentui/core/testing"
import { Array, Duration, Option } from "effect"

import { appLayerWith } from "@efftui/app/runtime.ts"
import { AppConfig } from "@efftui/config/AppConfig.ts"
import { frameShowing, press, pressLeader, startSession, statusRow } from "@efftui/testing/app-session.ts"
import { builtInThemes } from "@efftui/theme/catalog.ts"
import type { BuiltInThemeId } from "@efftui/theme/catalog.ts"
import { themeEntries } from "@efftui/theme/picker.ts"

setDefaultTimeout(Duration.toMillis(Duration.seconds(15)))

const tokyoNightApp = appLayerWith(AppConfig.layerTest({ theme: "tokyo-night", server: { port: 0 } }))

const startTokyoNight = (width = 140, height = 24) => startSession(tokyoNightApp, { width, height })

const openPicker = async (setup: TestRendererSetup) => {
  await pressLeader(setup)
  await press(setup, "t")
  await frameShowing(setup, "╭─ Themes ")
}

const typeInto = async (setup: TestRendererSetup, text: string) => {
  for (const character of text) {
    await press(setup, character)
  }
}

const hexColorsOf = (setup: TestRendererSetup, text: string) =>
  Array.findFirst(
    setup.captureSpans().lines.flatMap((line) => line.spans),
    (span) => span.text.includes(text)
  ).pipe(Option.map((span) => ({ fg: rgbToHex(span.fg), bg: rgbToHex(span.bg) })))

const appBackground = (setup: TestRendererSetup) =>
  Option.map(hexColorsOf(setup, "Server stopped"), (colors) => colors.bg)

const backgroundOf = (theme: BuiltInThemeId) => Option.some(builtInThemes[theme].palette.background)

const listedTitles = (setup: TestRendererSetup) => {
  const frame = setup.captureCharFrame()

  return Array.filter(
    Array.map(themeEntries(Option.none()), (entry) => entry.title),
    (title) => frame.includes(`│ ▸ ${title} `) || frame.includes(`│   ${title} `)
  )
}

describe("the theme picker", () => {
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
        bg: builtInThemes["tokyo-night"].palette.selection
      })
    )
    expect(statusRow(setup)).toBe(" esc cancel  enter choose  down/up select")
  })

  test("down and up, and ctrl+n and ctrl+p, repaint the whole app in the highlighted theme", async () => {
    const setup = await startTokyoNight()

    await openPicker(setup)

    const trail = []

    for (const [key, modifiers] of [
      ["ARROW_DOWN", {}],
      ["ARROW_DOWN", {}],
      ["p", { ctrl: true }],
      ["ARROW_UP", {}],
      ["n", { ctrl: true }]
    ] as const) {
      await press(setup, key, modifiers)
      trail.push(appBackground(setup))
    }

    expect(trail).toEqual([
      backgroundOf("vantablack"),
      backgroundOf("vscode-dark-plus"),
      backgroundOf("vantablack"),
      backgroundOf("tokyo-night"),
      backgroundOf("vantablack")
    ])
    expect(setup.captureCharFrame()).toContain("│ ▸ Vantablack ")
  })

  test("typing filters the list by title and previews the first match; clearing it previews the opening theme", async () => {
    const setup = await startTokyoNight()

    await openPicker(setup)
    await typeInto(setup, "dark")

    expect(listedTitles(setup)).toEqual(["GitHub Dark", "VS Code Dark+"])
    expect(setup.captureCharFrame()).toContain("│ ▸ GitHub Dark ")
    expect(appBackground(setup)).toEqual(backgroundOf("github-dark"))

    for (const _ of "dark") {
      await press(setup, "BACKSPACE")
    }

    expect(appBackground(setup)).toEqual(backgroundOf("tokyo-night"))
    expect(setup.captureCharFrame()).toContain("│ ▸ Tokyo Night  current ")
  })

  test("a filter matching nothing says so and keeps the opening theme shown", async () => {
    const setup = await startTokyoNight()

    await openPicker(setup)
    await press(setup, "ARROW_DOWN")
    await typeInto(setup, "zzz")

    expect(setup.captureCharFrame()).toContain("│   No themes match ")
    expect(listedTitles(setup)).toEqual([])
    expect(setup.captureCharFrame()).not.toContain("│ ▸ ")
    expect(appBackground(setup)).toEqual(backgroundOf("tokyo-night"))
  })

  test("esc closes the dialog and restores the opening theme", async () => {
    const setup = await startTokyoNight()

    await openPicker(setup)
    await press(setup, "ARROW_DOWN")
    await press(setup, "ARROW_DOWN")
    await press(setup, "ESCAPE")

    expect(setup.captureCharFrame()).not.toContain("╭─ Themes ")
    expect(appBackground(setup)).toEqual(backgroundOf("tokyo-night"))
  })

  test("enter closes the dialog on the highlighted theme, which the next opening marks as current", async () => {
    const setup = await startTokyoNight()

    await openPicker(setup)
    await press(setup, "ARROW_DOWN")
    await press(setup, "RETURN")

    expect(setup.captureCharFrame()).not.toContain("╭─ Themes ")
    expect(appBackground(setup)).toEqual(backgroundOf("vantablack"))

    await openPicker(setup)

    expect(setup.captureCharFrame()).toContain("│ ▸ Vantablack  current ")
  })

  test("at 80 x 24 the dialog fits above the status line and scrolls to keep the highlighted theme in view", async () => {
    const setup = await startTokyoNight(80, 24)

    await openPicker(setup)

    const rows = setup.captureCharFrame().trimEnd().split("\n")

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
      "White"
    ])
    expect(statusRow(setup)).toContain("esc cancel  enter choose")

    for (const _ of Array.range(1, 4)) {
      await press(setup, "ARROW_DOWN")
    }

    expect(setup.captureCharFrame()).toContain("│ ▸ Catppuccin ")
    expect(listedTitles(setup)).toHaveLength(17)
    expect(listedTitles(setup).at(-1)).toBe("Nord")
  })
})
