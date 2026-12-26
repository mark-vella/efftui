import { describe, expect, test } from "bun:test"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { legible } from "./legible.ts"
import { fromOmarchyColors, OmarchyColors } from "./omarchy.ts"
import { Theme } from "./palette.ts"

const decodeColors = Function.flow(Schema.decodeResult(OmarchyColors), Result.getOrThrow)

const decodeUnknownColors = Function.flow(Schema.decodeUnknownResult(OmarchyColors), Result.getOrThrow)

const decodeTheme = Function.flow(Schema.decodeResult(Theme), Result.getOrThrow)

type ColorStrings = { readonly [Key in Exclude<keyof OmarchyColors, "accent">]: string } & {
  readonly accent: Option.Option<string>
}

const ethereal = {
  background: "#060B1E",
  dark_background: "#040816",
  lighter_background: "#131a3a",
  foreground: "#ffcead",
  dark_foreground: "#6d7db6",
  light_foreground: "#c9b8a6",
  muted: "#6d7db6",
  selection: "#252e56",
  accent: "#7d82d9",
  red: "#ED5B5A",
  green: "#92a593",
  yellow: "#E9BB4F",
  orange: "#eb8b54",
  blue: "#7d82d9",
  bright_red: "#faaaa9",
  bright_green: "#c4cfc4",
  bright_yellow: "#f7dc9c",
  bright_blue: "#c2c4f0",
}

const lupine = {
  background: "#fafafa",
  dark_background: "#ececec",
  lighter_background: "#f5f5f5",
  foreground: "#212121",
  dark_foreground: "#757575",
  light_foreground: "#424242",
  muted: "#9e9e9e",
  selection: "#d0d0d0",
  accent: "#3264eb",
  red: "#c900c4",
  green: "#4a2fd0",
  yellow: "#026fde",
  orange: "#026fde",
  blue: "#3264eb",
  bright_red: "#f930fb",
  bright_green: "#9f85e0",
  bright_yellow: "#358fff",
  bright_blue: "#5482ff",
}

describe("OmarchyColors", () => {
  test("fills the keys a semantic colors.toml leaves out as omarchy-theme-color does", () => {
    expect<ColorStrings>(
      decodeColors({
        background: "#1A1B26",
        foreground: "#c0caf5",
        accent: "#7aa2f7",
        red: "#f7768e",
        green: "#9ece6a",
        yellow: "#e0af68",
        blue: "#7aa2f7",
      }),
    ).toEqual({
      background: "#1a1b26",
      dark_background: "#14141d",
      lighter_background: "#1a1b26",
      foreground: "#c0caf5",
      dark_foreground: "#c0caf5",
      light_foreground: "#c0caf5",
      muted: "#c0caf5",
      selection: "#1a1b26",
      accent: Option.some("#7aa2f7"),
      red: "#f7768e",
      green: "#9ece6a",
      yellow: "#e0af68",
      orange: "#e0af68",
      blue: "#7aa2f7",
      bright_red: "#f991a5",
      bright_green: "#b1d888",
      bright_yellow: "#e6bf86",
      bright_blue: "#95b5f9",
    })
  })

  test("reads a legacy colors.toml that names its colours color0 to color15", () => {
    expect<ColorStrings>(
      decodeColors({
        accent: "#7aa2f7",
        color0: "#15161e",
        color1: "#f7768e",
        color2: "#9ece6a",
        color3: "#e0af68",
        color4: "#7aa2f7",
        color7: "#a9b1d6",
        color8: "#414868",
        color9: "#ff899d",
      }),
    ).toEqual({
      background: "#15161e",
      dark_background: "#101117",
      lighter_background: "#15161e",
      foreground: "#a9b1d6",
      dark_foreground: "#414868",
      light_foreground: "#a9b1d6",
      muted: "#414868",
      selection: "#414868",
      accent: Option.some("#7aa2f7"),
      red: "#f7768e",
      green: "#9ece6a",
      yellow: "#e0af68",
      orange: "#e0af68",
      blue: "#7aa2f7",
      bright_red: "#ff899d",
      bright_green: "#b1d888",
      bright_yellow: "#e6bf86",
      bright_blue: "#95b5f9",
    })
  })

  test("rejects a colors.toml with no blue under any name", () => {
    const { blue: _, ...withoutBlue } = lupine

    expect(() => decodeColors(withoutBlue)).toThrow(
      "Missing or invalid background, foreground, red, green, yellow or blue colour. Set each to a hex colour such as #112233 or #123",
    )
  })

  test("reads a colors.toml with no accent, which Omarchy leaves without one", () => {
    const { accent: _, ...withoutAccent } = ethereal

    expect(decodeColors(withoutAccent).accent).toEqual(Option.none())
  })

  test("counts a value that is not a #rrggbb or #rgb colour as missing, and widens #rgb", () => {
    const colors = decodeUnknownColors({
      background: "#1A1B26",
      foreground: "#FED",
      red: "#f7768e",
      green: "#9ece6a",
      yellow: "#e0af68",
      blue: "#7aa2f7",
      color8: "#414868",
      selection: "rgb(40, 52, 87)",
      muted: "slategray",
      orange: 7,
    })

    expect<ReadonlyArray<string>>([colors.foreground, colors.selection, colors.muted, colors.orange]).toEqual([
      "#ffeedd",
      "#414868",
      "#414868",
      "#e0af68",
    ])
  })

  test("rejects a colors.toml whose only blue is not a colour", () => {
    expect(() => decodeColors({ ...lupine, blue: "blue" })).toThrow(
      "Missing or invalid background, foreground, red, green, yellow or blue colour. Set each to a hex colour such as #112233 or #123",
    )
  })
})

describe("fromOmarchyColors", () => {
  test("turns a dark colors.toml into its aether-based palette from palettes.json, made legible", () => {
    const aether = decodeTheme({
      background: "#060b1e",
      backgroundPanel: "#040816",
      selection: "#131a3a",
      text: "#ffcead",
      textMuted: "#c9b8a6",
      border: "#6d7db6",
      borderActive: "#7d82d9",
      primary: "#7d82d9",
      accent: "#eb8b54",
      info: "#7d82d9",
      success: "#92a593",
      warning: "#e9bb4f",
      error: "#faaaa9",
    })

    const palette = fromOmarchyColors(decodeColors(ethereal))

    expect(palette).toEqual(legible(aether))
    expect<Record<keyof Theme, string>>(palette).toEqual({
      background: "#060b1e",
      backgroundPanel: "#040816",
      selection: "#182149",
      text: "#ffcead",
      textMuted: "#c9b8a6",
      border: "#48578f",
      borderActive: "#7e83d9",
      primary: "#7e83d9",
      accent: "#eb8b54",
      info: "#7e83d9",
      success: "#92a593",
      warning: "#e9bb4f",
      error: "#faaaa9",
    })
  })

  test("turns a light colors.toml into its aether-based palette from palettes.json, made legible", () => {
    const aether = decodeTheme({
      background: "#fafafa",
      backgroundPanel: "#ececec",
      selection: "#d0d0d0",
      text: "#212121",
      textMuted: "#424242",
      border: "#9e9e9e",
      borderActive: "#3264eb",
      primary: "#3264eb",
      accent: "#3264eb",
      info: "#3264eb",
      success: "#4a2fd0",
      warning: "#026fde",
      error: "#c900c4",
    })

    const palette = fromOmarchyColors(decodeColors(lupine))

    expect(palette).toEqual(legible(aether))
    expect<Record<keyof Theme, string>>(palette).toEqual({
      background: "#fafafa",
      backgroundPanel: "#ececec",
      selection: "#d0d0d0",
      text: "#212121",
      textMuted: "#424242",
      border: "#9e9e9e",
      borderActive: "#154ada",
      primary: "#154ada",
      accent: "#154ada",
      info: "#154ada",
      success: "#4a2fd0",
      warning: "#0258b0",
      error: "#a1009d",
    })
  })
})
