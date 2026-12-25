import type { DebuggerStatus } from "@efftui/debugger/DebugAuthority.ts"

import { pauseNotice, unknownFacts } from "./pause.ts"
import type { CurrentFiber, DebugFacts, DefectCheck } from "./pause.ts"
import * as Session from "./session.ts"

/** What the rest of the TUI reads of the debug session. */
export type SharedSession = {
  readonly view: Session.SessionView
  /** The address this TUI last tried to attach to. */
  readonly url: string
  readonly status: DebuggerStatus
  readonly claims: ReadonlyArray<Session.ForeignClaim>
  readonly facts: DebugFacts
}

export const sharedSession = (
  session: Session.SessionState & { readonly check: DefectCheck; readonly current: CurrentFiber },
): SharedSession => {
  const view = Session.sessionView(session)

  return {
    view,
    url: session.url,
    status: session.status,
    claims: Session.foreignClaims(session),
    facts: {
      notice: pauseNotice(view, session.check),
      current: session.current,
      heldElsewhere: Session.heldElsewhere(session),
    },
  }
}

export const noSession: SharedSession = {
  view: Session.sessionView(Session.initialSession),
  url: "",
  status: Session.detachedStatus,
  claims: [],
  facts: unknownFacts,
}
