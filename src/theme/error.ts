import * as Schema from "effect/Schema"

export class ThemeNotSaved extends Schema.TaggedError<ThemeNotSaved, { readonly brand: unique symbol }>()(
  "ThemeState.ThemeNotSaved",
  {
    reason: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message() {
    return `Could not save the theme for future runs: ${this.reason}`
  }
}

export class OmarchyColorsNotParsed extends Schema.TaggedError<
  OmarchyColorsNotParsed,
  { readonly brand: unique symbol }
>()("OmarchyTheme.ColorsNotParsed", { file: Schema.String, cause: Schema.Defect() }) {
  override get message() {
    return `Could not load the Omarchy colours from ${this.file}: invalid TOML. Correct the TOML syntax in this file.`
  }
}
