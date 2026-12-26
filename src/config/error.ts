import * as Schema from "effect/Schema"

/** The config file could not be read or decoded, so the app runs on the defaults instead. */
export class ConfigFileIgnored extends Schema.TaggedError<ConfigFileIgnored, { readonly brand: unique symbol }>()(
  "AppConfig.ConfigFileIgnored",
  {
    file: Schema.String,
    issue: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message() {
    return `Could not load ${this.file}; using the default settings. ${this.issue}. Check the file and restart efftui after correcting it.`
  }
}
