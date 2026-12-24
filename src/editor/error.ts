import * as Schema from "effect/Schema"

export class NoEditor extends Schema.TaggedError<NoEditor, { readonly brand: unique symbol }>()("Editor.NoEditor", {}) {
  override get message() {
    return "Could not open source: no editor is configured. Set $VISUAL or $EDITOR before starting efftui, or set editor in $XDG_CONFIG_HOME/efftui/config.json (default ~/.config/efftui/config.json)."
  }
}

export class EditorFailed extends Schema.TaggedError<EditorFailed, { readonly brand: unique symbol }>()(
  "Editor.EditorFailed",
  {
    command: Schema.String,
    reason: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message() {
    return `Editor failed: ${this.command}: ${this.reason}. Check that the editor command works outside efftui.`
  }
}
