import * as Atom from "effect/reactivity/Atom"
import * as UiAtom from "effect/ui/UiAtom"

export const attachDraftAtom = Atom.make("").pipe(Atom.keepAlive)

/** The address in the attach dialog. */
export const AttachDraft = UiAtom.share(attachDraftAtom, { name: "AttachDraft" })
