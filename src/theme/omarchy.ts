import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"
import * as SchemaGetter from "effect/SchemaGetter"
import * as SchemaIssue from "effect/SchemaIssue"
import * as SchemaTransformation from "effect/SchemaTransformation"
import * as String from "effect/String"

import { RGBA, rgbToHex } from "@opentui/core"

import { contrast } from "./contrast.ts"
import * as Legible from "./legible.ts"
import { HexColor } from "./palette.ts"
import type { Theme } from "./palette.ts"

const shortHex = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/

const FileColor = Schema.String.pipe(
  Schema.decodeTo(
    HexColor,
    SchemaTransformation.transform({
      decode: (color: string) => String.toLowerCase(color).replace(shortHex, "#$1$1$2$2$3$3"),
      encode: Function.identity,
    }),
  ),
  Schema.catchDecoding(() => Effect.succeedNone),
  Schema.optionalKey,
)

type OmarchyColorsFile = typeof OmarchyColorsFile.Type

const OmarchyColorsFile = Schema.Struct({
  background: FileColor,
  bg: FileColor,
  dark_background: FileColor,
  dark_bg: FileColor,
  lighter_background: FileColor,
  lighter_bg: FileColor,
  foreground: FileColor,
  fg: FileColor,
  dark_foreground: FileColor,
  dark_fg: FileColor,
  light_foreground: FileColor,
  light_fg: FileColor,
  muted: FileColor,
  selection: FileColor,
  selection_background: FileColor,
  accent: FileColor,
  red: FileColor,
  green: FileColor,
  yellow: FileColor,
  orange: FileColor,
  blue: FileColor,
  bright_red: FileColor,
  bright_green: FileColor,
  bright_yellow: FileColor,
  bright_blue: FileColor,
  color0: FileColor,
  color1: FileColor,
  color2: FileColor,
  color3: FileColor,
  color4: FileColor,
  color7: FileColor,
  color8: FileColor,
  color9: FileColor,
  color10: FileColor,
  color11: FileColor,
  color12: FileColor,
})

const ResolvedColors = Schema.Struct({
  background: HexColor,
  dark_background: HexColor,
  lighter_background: HexColor,
  foreground: HexColor,
  dark_foreground: HexColor,
  light_foreground: HexColor,
  muted: HexColor,
  selection: HexColor,
  accent: HexColor.pipe(Schema.Option),
  red: HexColor,
  green: HexColor,
  yellow: HexColor,
  orange: HexColor,
  blue: HexColor,
  bright_red: HexColor,
  bright_green: HexColor,
  bright_yellow: HexColor,
  bright_blue: HexColor,
})

const black = HexColor.make("#000000")

const white = HexColor.make("#ffffff")

const blend = (color: HexColor, alpha: number, base: HexColor) => {
  const [red, green, blue] = RGBA.fromHex(color).toInts()
  const [baseRed, baseGreen, baseBlue] = RGBA.fromHex(base).toInts()
  const channel = (over: number, under: number) => Math.floor(alpha * over + (1 - alpha) * under + 0.5)

  return HexColor.make(
    rgbToHex(RGBA.fromInts(channel(red, baseRed), channel(green, baseGreen), channel(blue, baseBlue))),
  )
}

const resolvedColors = (file: OmarchyColorsFile) =>
  Option.all({
    background: Option.fromUndefinedOr(file.background ?? file.bg ?? file.color0),
    foreground: Option.fromUndefinedOr(file.foreground ?? file.fg ?? file.color7),
    red: Option.fromUndefinedOr(file.red ?? file.color1),
    green: Option.fromUndefinedOr(file.green ?? file.color2),
    yellow: Option.fromUndefinedOr(file.yellow ?? file.color3),
    blue: Option.fromUndefinedOr(file.blue ?? file.color4),
  }).pipe(
    Option.map((named) => {
      const darkForeground = file.dark_foreground ?? file.dark_fg ?? file.color8 ?? named.foreground

      return {
        ...named,
        accent: Option.fromUndefinedOr(file.accent),
        dark_background: file.dark_background ?? file.dark_bg ?? blend(black, 0.25, named.background),
        lighter_background: file.lighter_background ?? file.lighter_bg ?? named.background,
        dark_foreground: darkForeground,
        light_foreground: file.light_foreground ?? file.light_fg ?? named.foreground,
        muted: file.muted ?? file.color8 ?? darkForeground,
        selection: file.selection ?? file.selection_background ?? file.color8 ?? named.background,
        orange: file.orange ?? named.yellow,
        bright_red: file.bright_red ?? file.color9 ?? blend(white, 0.2, named.red),
        bright_green: file.bright_green ?? file.color10 ?? blend(white, 0.2, named.green),
        bright_yellow: file.bright_yellow ?? file.color11 ?? blend(white, 0.2, named.yellow),
        bright_blue: file.bright_blue ?? file.color12 ?? blend(white, 0.2, named.blue),
      }
    }),
  )

export type OmarchyColors = typeof OmarchyColors.Type

/**
 * An Omarchy theme's `colors.toml`, with the keys it leaves out filled in as `omarchy-theme-color` fills them:
 * legacy short names (`bg`, `fg`, ...) and ANSI `color0`-`color12` stand in for the semantic names, and missing
 * shades are mixed from the base colours. A value that is not a `#rrggbb` or `#rgb` colour counts as missing, and
 * `accent` may stay missing, as Omarchy gives it no fallback. Decoding fails when background, foreground, red, green,
 * yellow or blue is missing under every name.
 */
export const OmarchyColors = OmarchyColorsFile.pipe(
  Schema.decodeTo(ResolvedColors, {
    decode: SchemaGetter.transformEffect((file) =>
      Effect.fromOption(
        resolvedColors(file),
        () =>
          new SchemaIssue.InvalidValue({
            message:
              "Missing or invalid background, foreground, red, green, yellow or blue colour. Set each to a hex colour such as #112233 or #123",
          }),
      ),
    ),
    encode: SchemaGetter.forbiddenEncoding,
  }),
)

const minimumSelectionCandidateContrast = 1.1

type SlotCandidates = {
  readonly choices: Array.NonEmptyReadonlyArray<HexColor>
  readonly avoid: ReadonlyArray<HexColor>
}

const firstReadable = (candidates: SlotCandidates, backgrounds: Array.NonEmptyReadonlyArray<HexColor>) => {
  const distinct = Array.difference(candidates.choices, candidates.avoid)
  const pool = Array.isReadonlyArrayNonEmpty(distinct) ? distinct : candidates.choices

  const worstContrast = (color: HexColor) =>
    Function.pipe(
      backgrounds,
      Array.map((background) => contrast(color, background)),
      Array.min(Order.Number),
    )

  return Array.findFirst(pool, Legible.readsOn(backgrounds)).pipe(
    Option.getOrElse(() => Array.max(pool, Order.mapInput(Order.Number, worstContrast))),
  )
}

const mostLegibleSelection = (palettes: Array.NonEmptyReadonlyArray<Theme>, faithful: Theme) => {
  const deviations = (palette: Theme) => Array.countBy(Record.keys(palette), (slot) => palette[slot] !== faithful[slot])

  return Array.min(
    palettes,
    Order.mapInput(Order.Tuple([Order.Number, Order.Number]), (palette): readonly [number, number] => [
      Legible.illegiblePairCount(palette),
      deviations(palette),
    ]),
  )
}

const aetherPalette = (colors: OmarchyColors): Theme => {
  const { background, foreground, muted } = colors
  const backgroundPanel = colors.dark_background

  const slots = {
    textMuted: { choices: [muted, colors.dark_foreground, colors.light_foreground], avoid: [foreground] },
    borderActive: {
      choices: [blend(colors.blue, 0.8, background), colors.blue, colors.bright_blue, ...Option.toArray(colors.accent)],
      avoid: [foreground, muted],
    },
    primary: { choices: [colors.blue, colors.bright_blue], avoid: [foreground] },
    accent: { choices: [colors.orange, ...Option.toArray(colors.accent), colors.bright_yellow], avoid: [foreground] },
    info: { choices: [colors.blue, colors.bright_blue], avoid: [foreground] },
    success: { choices: [colors.green, colors.bright_green], avoid: [foreground] },
    warning: { choices: [colors.yellow, colors.bright_yellow], avoid: [foreground] },
    error: { choices: [colors.bright_red, colors.red], avoid: [foreground] },
  } satisfies Record.ReadonlyRecord<string, SlotCandidates>

  const faithful: Theme = {
    background,
    backgroundPanel,
    selection: colors.selection,
    text: foreground,
    border: muted,
    ...Record.map(slots, (slot) => Array.headNonEmpty(slot.choices)),
  }

  const withSelection = (selection: HexColor): Theme => ({
    ...faithful,
    selection,
    ...Record.map(slots, (slot) => firstReadable(slot, [background, backgroundPanel, selection])),
  })

  const distinctSelections = Array.filter(
    [colors.selection, colors.lighter_background, blend(foreground, 0.2, background), blend(muted, 0.8, background)],
    (selection) =>
      selection !== background &&
      selection !== backgroundPanel &&
      contrast(selection, background) >= minimumSelectionCandidateContrast,
  )

  const selections: Array.NonEmptyReadonlyArray<HexColor> = Array.isReadonlyArrayNonEmpty(distinctSelections)
    ? distinctSelections
    : [colors.selection]

  return mostLegibleSelection(Array.map(selections, withSelection), faithful)
}

/**
 * The palette for an Omarchy theme without its own Neovim colourscheme, from the colours aether.nvim v3 derives from
 * the theme's colours, made {@link legible}.
 */
export const fromOmarchyColors = (colors: OmarchyColors): Theme => Legible.legible(aetherPalette(colors))
