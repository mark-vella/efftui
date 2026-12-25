import type { DebuggerStatus } from "@efftui/debugger/DebugAuthority.ts"

import * as PauseNotices from "./pause.ts"
import * as Session from "./session.ts"

/** What the rest of the TUI reads of the debug session. */
export type SharedSession = {
  readonly view: Session.SessionView
  readonly status: DebuggerStatus
  readonly claims: ReadonlyArray<Session.ForeignClaim>
  readonly facts: PauseNotices.DebugFacts
}

export const sharedSession = (
  session: Session.SessionState & {
    readonly check: PauseNotices.DefectCheck
    readonly current: PauseNotices.CurrentFiber
  },
): SharedSession => {
  const view = Session.sessionView(session)

  return {
    view,
    status: session.status,
    claims: Session.foreignClaims(session),
    facts: {
      notice: PauseNotices.pauseNotice(view, session.check),
      current: session.current,
      heldElsewhere: Session.heldElsewhere(session),
    },
  }
}
