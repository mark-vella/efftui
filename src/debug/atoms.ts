import * as AsyncResult from "effect/reactivity/AsyncResult"
import * as Atom from "effect/reactivity/Atom"
import * as UiAtom from "effect/ui/UiAtom"

import { appRuntime } from "@efftui/app/runtime.ts"
import { createActorAtoms } from "@xstate/effect/atom"

import { pauseNotice } from "./pause.ts"
import type { CurrentFiber, DefectCheck } from "./pause.ts"
import { foreignClaims, heldElsewhere, sessionMachine, sessionView } from "./session-machine.ts"

const attachDraftAtom = Atom.make("").pipe(Atom.keepAlive)

/** The address in the attach dialog. */
export const AttachDraft = UiAtom.share(attachDraftAtom, { name: "AttachDraft" })

export const debugSession = createActorAtoms(appRuntime, sessionMachine)

export const sessionViewAtom = debugSession.select(sessionView)

export const lastAttachUrlAtom = debugSession.select((snapshot) => snapshot.context.url)

export const debuggerStatusAtom = debugSession.select((snapshot) => snapshot.context.status)

export const foreignClaimsAtom = debugSession.select(foreignClaims)

export const heldElsewhereAtom = debugSession.select(heldElsewhere)

export const defectCheckChannel = Atom.keepAlive(Atom.make<AsyncResult.AsyncResult<DefectCheck>>(AsyncResult.initial()))

export const currentFiberChannel = Atom.keepAlive(
  Atom.make<AsyncResult.AsyncResult<CurrentFiber>>(AsyncResult.initial()),
)

export const pauseNoticeAtom = Atom.make((get) =>
  AsyncResult.map(
    AsyncResult.all({ session: get(sessionViewAtom), check: get(defectCheckChannel) }),
    ({ session, check }) => pauseNotice(session, check),
  ),
)

export const debugFactsAtom = Atom.make((get) =>
  AsyncResult.all({
    notice: get(pauseNoticeAtom),
    current: get(currentFiberChannel),
    heldElsewhere: get(heldElsewhereAtom),
  }),
)
