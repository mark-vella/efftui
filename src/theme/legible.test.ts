import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { RGBA } from "@opentui/core"

import { contrast } from "./contrast.ts"
import { legible } from "./legible.ts"
import { Theme } from "./palette.ts"

const decodeTheme = Function.flow(Schema.decodeResult(Theme), Result.getOrThrow)

const tokyoNight = {
  background: "#1a1b26",
  backgroundPanel: "#16161e",
  selection: "#283457",
  text: "#c0caf5",
  textMuted: "#a9b1d6",
  border: "#15161e",
  borderActive: "#7aa2f7",
  primary: "#7aa2f7",
  accent: "#ff9e64",
  info: "#0db9d7",
  success: "#9ece6a",
  warning: "#e0af68",
  error: "#f7768e",
}

const rosePine = {
  background: "#faf4ed",
  backgroundPanel: "#fffaf3",
  selection: "#eae2e3",
  text: "#464261",
  textMuted: "#797593",
  border: "#9893a5",
  borderActive: "#286983",
  primary: "#286983",
  accent: "#ea9d34",
  info: "#286983",
  success: "#6d8f89",
  warning: "#ea9d34",
  error: "#b4637a",
}

const githubLight = {
  background: "#ffffff",
  backgroundPanel: "#f6f8fa",
  selection: "#eff1f3",
  text: "#1f2328",
  textMuted: "#656d76",
  border: "#d0d7de",
  borderActive: "#0969da",
  primary: "#0969da",
  accent: "#bc4c00",
  info: "#0969da",
  success: "#1a7f37",
  warning: "#9a6700",
  error: "#cf222e",
}

const vantablack = {
  background: "#000000",
  backgroundPanel: "#090909",
  selection: "#222222",
  text: "#ffffff",
  textMuted: "#ececec",
  border: "#7a7a7a",
  borderActive: "#8d8d8d",
  primary: "#8d8d8d",
  accent: "#b9b9b9",
  info: "#8d8d8d",
  success: "#b6b6b6",
  warning: "#cecece",
  error: "#a4a4a4",
}

const warmHueAndSaturation = (color: string) => {
  const { r, g, b } = RGBA.fromHex(color)
  const max = Number.max(r, Number.max(g, b))
  const min = Number.min(r, Number.min(g, b))
  const lightness = (max + min) / 2

  return [(60 * (g - b)) / (max - min), (100 * (max - lightness)) / Number.min(lightness, 1 - lightness)]
}

describe("legible", () => {
  test("a palette that meets every floor and whose text colours all read at 4.5:1 comes back unchanged", () => {
    const shippedTokyoNight = decodeTheme({ ...tokyoNight, border: "#36394d" })

    expect(legible(shippedTokyoNight)).toEqual(shippedTokyoNight)
  })

  test("a border under 1.5:1 on the background or the panel lightens just enough on a dark theme", () => {
    const shipped = legible(decodeTheme(tokyoNight))

    expect(shipped).toEqual(decodeTheme({ ...tokyoNight, border: "#36394d" }))
    expect(
      Array.map([tokyoNight.background, tokyoNight.backgroundPanel], (background) =>
        contrast(shipped.border, background).toFixed(2),
      ),
    ).toEqual(["1.51", "1.58"])
  })

  test("a selection under 1.25:1 on the background or the panel darkens just enough on a light theme", () => {
    const { selection } = legible(decodeTheme(githubLight))

    expect<string>(selection).toBe("#dbdfe4")
    expect(contrast(selection, githubLight.backgroundPanel).toFixed(2)).toBe("1.26")
  })

  test("on a light background a colour under 4.5:1 on the moved selection darkens just enough, keeping its hue and saturation", () => {
    const { selection, accent } = legible(decodeTheme(rosePine))

    expect<ReadonlyArray<string>>([selection, accent]).toEqual(["#e4dadc", "#8a550e"])
    expect(
      Array.map([rosePine.background, rosePine.backgroundPanel, selection], (background) =>
        contrast(accent, background).toFixed(2),
      ),
    ).toEqual(["5.68", "5.97", "4.54"])

    for (const color of [rosePine.accent, accent]) {
      const [hue, saturation] = warmHueAndSaturation(color)

      expect(hue).toBeCloseTo(34.6, 0)
      expect(saturation).toBeCloseTo(81.3, 0)
    }
  })

  test("a text colour that reads on the upstream selection but not on the moved one moves, and the rest stay", () => {
    const { text, border, borderActive } = legible(decodeTheme(rosePine))

    expect(contrast(rosePine.borderActive, rosePine.selection).toFixed(2)).toBe("4.79")
    expect<ReadonlyArray<string>>([text, border, borderActive]).toEqual(["#464261", "#9893a5", "#286882"])
  })

  test("a border under 2:1 from the focused border darkens towards a dark background just enough, keeping 1.5:1", () => {
    const shipped = legible(decodeTheme(vantablack))

    expect(contrast(vantablack.border, vantablack.borderActive).toFixed(2)).toBe("1.29")
    expect(shipped).toEqual(decodeTheme({ ...vantablack, border: "#5c5c5c" }))
    expect(
      Array.map([shipped.borderActive, shipped.background, shipped.backgroundPanel], (color) =>
        contrast(shipped.border, color).toFixed(2),
      ),
    ).toEqual(["2.01", "3.14", "2.98"])
  })

  test("a border under 2:1 from the focused border lightens towards a light background just enough", () => {
    const shipped = legible(decodeTheme({ ...githubLight, border: "#57606a" }))

    expect<ReadonlyArray<string>>([shipped.border, shipped.borderActive]).toEqual(["#8c96a0", "#085fc6"])
    expect(
      Array.map([shipped.borderActive, shipped.background, shipped.backgroundPanel], (color) =>
        contrast(shipped.border, color).toFixed(2),
      ),
    ).toEqual(["2.02", "3.01", "2.82"])
  })

  test("on a dark background a colour under 4.5:1 lightens", () => {
    const gruvboxError = legible(
      decodeTheme({
        ...tokyoNight,
        background: "#282828",
        backgroundPanel: "#282828",
        selection: "#3c3836",
        error: "#fb4934",
      }),
    ).error

    expect<string>(gruvboxError).toBe("#fc7b6b")
  })

  test("a colour no lightness can make read on every background becomes the text colour when that reads", () => {
    const split = legible(
      decodeTheme({
        ...tokyoNight,
        background: "#000000",
        backgroundPanel: "#000000",
        selection: "#ffffff",
        text: "#767676",
        error: "#ff0000",
      }),
    )

    expect<ReadonlyArray<string>>([split.text, split.error]).toEqual(["#767676", "#767676"])
  })

  test("a colour no lightness can save, when the text colour does not read either, becomes white or black, whichever reads better", () => {
    const greyOnBlack = legible(
      decodeTheme({
        ...tokyoNight,
        background: "#777777",
        backgroundPanel: "#777777",
        selection: "#000000",
        error: "#ff0000",
      }),
    )

    expect<ReadonlyArray<string>>([greyOnBlack.text, greyOnBlack.error]).toEqual(["#ffffff", "#ffffff"])
    expect(
      Array.map(["#777777", "#000000"], (background) => contrast(greyOnBlack.error, background).toFixed(2)),
    ).toEqual(["4.48", "21.00"])
  })
})
