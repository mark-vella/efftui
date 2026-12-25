import { expect, test } from "bun:test"
import * as Option from "effect/Option"

import * as PauseNotices from "./pause.ts"
import { SessionView } from "./session.ts"

const raisedAt = { path: "/app/src/payment.ts", line: 84, column: 12 }

const pausedAt = SessionView.cases.Attached.make({
  dialect: Option.some("WebKit"),
  pause: Option.some({ reason: "other", location: Option.some({ path: "/app/src/order.ts", line: 3, column: 1 }) }),
  problem: Option.none(),
})

const checks = {
  checking: PauseNotices.DefectCheck.cases.Checking.make({}),
  defect: PauseNotices.DefectCheck.cases.Defect.make({ location: Option.some(raisedAt) }),
  none: PauseNotices.DefectCheck.cases.NoDefect.make({}),
}

test("a pause reads as a defect once the Breakpoints pane finds one, and as its own reason otherwise", () => {
  expect([
    PauseNotices.pauseNotice(pausedAt, checks.checking),
    PauseNotices.pauseNotice(pausedAt, checks.defect),
    PauseNotices.pauseNotice(pausedAt, checks.none),
  ]).toEqual([
    PauseNotices.PauseNotice.cases.Reading.make({ reason: "other" }),
    PauseNotices.PauseNotice.cases.Defect.make({ location: Option.some(raisedAt) }),
    PauseNotices.PauseNotice.cases.Stopped.make({
      reason: "other",
      location: Option.some({ path: "/app/src/order.ts", line: 3, column: 1 }),
      transpiled: true,
    }),
  ])
})

test("a session that is not paused says so whatever the Breakpoints pane last found", () => {
  const running = SessionView.cases.Attached.make({
    dialect: Option.some("Cdp"),
    pause: Option.none(),
    problem: Option.none(),
  })

  const failed = SessionView.cases.Failed.make({ problem: Option.some("socket closed"), remedy: "StartDebuggee" })

  expect([
    PauseNotices.pauseNotice(SessionView.cases.Detached.make({ agentEnded: Option.none() }), checks.defect),
    PauseNotices.pauseNotice(running, checks.defect),
    PauseNotices.pauseNotice(failed, checks.defect),
    PauseNotices.pauseNotice(SessionView.cases.Attaching.make({ url: "ws://x" }), checks.defect),
  ]).toEqual([
    PauseNotices.PauseNotice.cases.Detached.make({ agentEnded: Option.none() }),
    PauseNotices.PauseNotice.cases.Running.make({ dialect: Option.some("Cdp") }),
    PauseNotices.PauseNotice.cases.Failed.make({ problem: Option.some("socket closed"), remedy: "StartDebuggee" }),
    PauseNotices.PauseNotice.cases.Attaching.make({ url: "ws://x" }),
  ])
})
