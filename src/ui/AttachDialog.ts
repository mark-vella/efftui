import * as Function from "effect/Function"
import * as Schema from "effect/Schema"
import * as UiSchema from "effect/ui/UiSchema"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import { AttachDraft } from "@efftui/debug/atoms.ts"

import * as Overlay from "./overlay.ts"
import * as Shared from "./shared.ts"
import { safeText } from "./text.ts"

const AttachDialogMessage = UiSchema.TaggedEnum({ EditedAddress: { address: Schema.String } })

const FollowDraft = Overlay.followText({
  name: "AttachDialog.FollowDraft",
  atom: AttachDraft.atom,
  textOf: Function.identity,
})

/** Asks for the inspector address of the program to debug. */
export const AttachDialog = OpenTui.component({
  name: "AttachDialog",
  model: Schema.Null,
  message: AttachDialogMessage,
  reads: { theme: Shared.Palette, draft: AttachDraft },
}).make({
  init: () => null,
  update: ($, message) =>
    AttachDialogMessage.match(message, {
      EditedAddress: (edited) => $.run(AttachDraft.set(edited.address)),
    }),
  view: (h) => {
    const { theme, draft } = h.reads

    return Overlay.dialog(
      { h, theme, title: "Attach Debug Session", width: 72, height: 5, gap: 0 },
      safeText(h, { fg: theme.textMuted }, "Inspector URL printed by node --inspect or bun --inspect:"),
      Overlay.dialogInput({ h, theme, placeholder: "ws://127.0.0.1:9229/…" })
        .value(draft)
        .onMount(FollowDraft())
        .on("input", (event) => AttachDialogMessage.EditedAddress({ address: event.value })),
    )
  },
})
