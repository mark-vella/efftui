import * as Atom from "effect/reactivity/Atom"
import * as UiAtom from "effect/ui/UiAtom"

import { noSession } from "./shared-session.ts"

export const attachDraftAtom = Atom.make("").pipe(Atom.keepAlive)

/** The address in the attach dialog. */
export const AttachDraft = UiAtom.share(attachDraftAtom, { name: "AttachDraft" })

const shownSessionAtom = Atom.make(noSession).pipe(Atom.keepAlive)

/** The debug session for the parts of the app that React still draws, which can only read atoms. */
export const ShownSession = UiAtom.share(shownSessionAtom, { name: "ShownSession" })

export const sessionViewAtom = Atom.map(shownSessionAtom, (session) => session.view)

export const foreignClaimsAtom = Atom.map(shownSessionAtom, (session) => session.claims)
