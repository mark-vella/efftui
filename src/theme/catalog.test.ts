import { expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Function from "effect/Function"

import { BuiltInThemeId, builtInThemes } from "./catalog.ts"
import { contrast } from "./contrast.ts"
import type { Theme } from "./palette.ts"

const textColors = [
  "text",
  "textMuted",
  "borderActive",
  "primary",
  "accent",
  "info",
  "success",
  "warning",
  "error",
] as const satisfies ReadonlyArray<keyof Theme>

const backgrounds = ["background", "backgroundPanel", "selection"] as const satisfies ReadonlyArray<keyof Theme>

type Floor = readonly [color: keyof Theme, background: keyof Theme, minimum: number]

const textFloors = Array.flatMap(textColors, (color) =>
  Array.map(backgrounds, (background): Floor => [color, background, 4.5]),
)

const outlineFloors: ReadonlyArray<Floor> = [
  ["selection", "background", 1.25],
  ["selection", "backgroundPanel", 1.25],
  ["border", "background", 1.5],
  ["border", "backgroundPanel", 1.5],
  ["borderActive", "border", 2],
]

const pairsUnder = (floors: ReadonlyArray<Floor>, theme: Theme) =>
  Function.pipe(
    floors,
    Array.map(([color, background, minimum]) => ({
      pair: `${color} on ${background}`,
      minimum,
      ratio: contrast(theme[color], theme[background]),
    })),
    Array.filter((measured) => measured.ratio < measured.minimum),
    Array.map((measured) => `${measured.pair}: ${measured.ratio.toFixed(2)}`),
  )

test("contrast is measured as WCAG defines it", () => {
  expect(contrast("#000000", "#ffffff")).toBe(21)
  expect(contrast("#777777", "#ffffff").toFixed(2)).toBe("4.48")
})

test("the catalog holds every Omarchy theme and the five editor themes, by title", () => {
  expect(Array.map(BuiltInThemeId.literals, (id) => builtInThemes[id].title)).toEqual([
    "Catppuccin",
    "Catppuccin Latte",
    "Ethereal",
    "Everforest",
    "Flexoki Light",
    "GitHub Dark",
    "GitHub Light",
    "Gruvbox",
    "Hackerman",
    "JetBrains Darcula",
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
})

test.each([...BuiltInThemeId.literals])(
  "every text colour of the %s theme reads at 4.5:1 or more on every background",
  (id) => {
    expect(pairsUnder(textFloors, builtInThemes[id].palette)).toEqual([])
  },
)

test.each([...BuiltInThemeId.literals])(
  "the %s theme's selection stands out at 1.25:1 and its border at 1.5:1 from the background and the panel, and its focused border at 2:1 from its border",
  (id) => {
    expect(pairsUnder(outlineFloors, builtInThemes[id].palette)).toEqual([])
  },
)
