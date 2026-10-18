import { Schema } from "effect"

export class ThemeNotSaved extends Schema.TaggedError<ThemeNotSaved>()("ThemeState.ThemeNotSaved", {
  reason: Schema.String,
  cause: Schema.Defect()
}) {
  override get message() {
    return `Could not save the theme for future runs: ${this.reason}`
  }
}

export class OmarchyColorsNotParsed extends Schema.TaggedError<OmarchyColorsNotParsed>()(
  "OmarchyTheme.ColorsNotParsed",
  { file: Schema.String, cause: Schema.Defect() }
) {
  override get message() {
    return `Could not load the Omarchy colours from ${this.file}: invalid TOML. Correct the TOML syntax in this file.`
  }
}
