import * as Schema from "effect/Schema"

export class ClipboardUnavailable extends Schema.TaggedError<ClipboardUnavailable, { readonly brand: unique symbol }>()(
  "Terminal.ClipboardUnavailable",
  {},
) {
  override get message() {
    return "Clipboard unavailable: could not send an OSC 52 clipboard write. Try copying again or use a terminal with OSC 52 support."
  }
}
