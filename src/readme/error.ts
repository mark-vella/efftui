import { Schema } from "effect"

export class CommandFailed extends Schema.TaggedError<CommandFailed>()("Readme.CommandFailed", {
  command: Schema.String,
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect())
}) {
  override get message() {
    return `${this.command} failed: ${this.detail}`
  }
}

export class BrowserFailed extends Schema.TaggedError<BrowserFailed>()("Readme.BrowserFailed", {
  step: Schema.String,
  cause: Schema.Defect()
}) {
  override get message() {
    return `Headless Chromium failed to ${this.step}`
  }
}

export class SceneTimedOut extends Schema.TaggedError<SceneTimedOut>()("Readme.SceneTimedOut", {
  expected: Schema.String,
  frame: Schema.String
}) {
  override get message() {
    return `The app never showed ${this.expected}; its last frame was:\n${this.frame}`
  }
}

export class ThemeNotShown extends Schema.TaggedError<ThemeNotShown>()("Readme.ThemeNotShown", {
  theme: Schema.String,
  detail: Schema.String
}) {
  override get message() {
    return `The still for ${this.theme} does not show it: ${this.detail}`
  }
}
