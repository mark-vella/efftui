import * as Schema from "effect/Schema"

export class CommandFailed extends Schema.TaggedError<CommandFailed, { readonly brand: unique symbol }>()(
  "Readme.CommandFailed",
  {
    command: Schema.String,
    detail: Schema.String,
    cause: Schema.Defect().pipe(Schema.optional),
  },
) {
  override get message() {
    return `${this.command} failed: ${this.detail}`
  }
}

export class FilesFailed extends Schema.TaggedError<FilesFailed, { readonly brand: unique symbol }>()(
  "Readme.FilesFailed",
  {
    detail: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message() {
    return `The README's image files could not be read or written: ${this.detail}`
  }
}

export class BrowserFailed extends Schema.TaggedError<BrowserFailed, { readonly brand: unique symbol }>()(
  "Readme.BrowserFailed",
  {
    step: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message() {
    return `Headless Chromium failed to ${this.step}`
  }
}

export class SceneTimedOut extends Schema.TaggedError<SceneTimedOut, { readonly brand: unique symbol }>()(
  "Readme.SceneTimedOut",
  {
    expected: Schema.String,
    frame: Schema.String,
  },
) {
  override get message() {
    return `The app never showed ${this.expected}; its last frame was:\n${this.frame}`
  }
}

export class ThemeNotShown extends Schema.TaggedError<ThemeNotShown, { readonly brand: unique symbol }>()(
  "Readme.ThemeNotShown",
  {
    theme: Schema.String,
    detail: Schema.String,
  },
) {
  override get message() {
    return `The still for ${this.theme} does not show it: ${this.detail}`
  }
}
