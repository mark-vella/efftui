import * as Schema from "effect/Schema"

import { SourceLocation } from "@efftui/editor/SourceLocation.ts"

/** Text the copy command puts on the clipboard, and how its notice names it, such as `http.route`. */
export const Copyable = Schema.Struct({ name: Schema.String, text: Schema.String })

export type Copyable = typeof Copyable.Type

/**
 * What the focused pane has under its cursor, for the copy and reveal commands: the text to copy, if the row has any,
 * and where its source is, or why there is none to reveal.
 */
export const Selected = Schema.Struct({
  copy: Schema.Option(Copyable),
  location: Schema.Result(SourceLocation, Schema.String),
})

export type Selected = typeof Selected.Type
