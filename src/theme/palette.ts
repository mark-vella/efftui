import * as Schema from "effect/Schema"

export type HexColor = typeof HexColor.Type

export const HexColor = Schema.String.check(Schema.isPattern(/^#[0-9a-f]{6}$/)).pipe(Schema.brand("HexColor"))

export type Theme = typeof Theme.Type

/** The colours every component draws with, by meaning rather than by hue. */
export const Theme = Schema.Struct({
  background: HexColor,
  backgroundPanel: HexColor,
  selection: HexColor,
  text: HexColor,
  textMuted: HexColor,
  border: HexColor,
  borderActive: HexColor,
  primary: HexColor,
  accent: HexColor,
  info: HexColor,
  success: HexColor,
  warning: HexColor,
  error: HexColor,
})
