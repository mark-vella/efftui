import { describe, expect, test } from "bun:test"
import * as Option from "effect/Option"

import { DefectCheck, PauseNotice, pauseNotice } from "./pause.ts"
import { SessionView } from "./session.ts"

const raisedAt = { path: "/app/src/payment.ts", line: 84, column: 12 }

const pausedAt = SessionView.cases.Attached.make({
  dialect: Option.some("WebKit"),
  pause: Option.some({ reason: "other", location: Option.some({ path: "/app/src/order.ts", line: 3, column: 1 }) }),
  problem: Option.none(),
})

const checks = {
  checking: DefectCheck.cases.Checking.make({}),
  defect: DefectCheck.cases.Defect.make({ location: Option.some(raisedAt) }),
  none: DefectCheck.cases.NoDefect.make({}),
}

describe("pauseNotice", () => {
  test("a pause reads as a defect once the Breakpoints pane finds one, and as its own reason otherwise", () => {
    expect([
      pauseNotice(pausedAt, checks.checking),
      pauseNotice(pausedAt, checks.defect),
      pauseNotice(pausedAt, checks.none),
    ]).toEqual([
      PauseNotice.cases.Reading.make({ reason: "other" }),
      PauseNotice.cases.Defect.make({ location: Option.some(raisedAt) }),
      PauseNotice.cases.Stopped.make({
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
      pauseNotice(SessionView.cases.Detached.make({ agentEnded: Option.none() }), checks.defect),
      pauseNotice(running, checks.defect),
      pauseNotice(failed, checks.defect),
      pauseNotice(SessionView.cases.Attaching.make({ url: "ws://x" }), checks.defect),
    ]).toEqual([
      PauseNotice.cases.Detached.make({ agentEnded: Option.none() }),
      PauseNotice.cases.Running.make({ dialect: Option.some("Cdp") }),
      PauseNotice.cases.Failed.make({ problem: Option.some("socket closed"), remedy: "StartDebuggee" }),
      PauseNotice.cases.Attaching.make({ url: "ws://x" }),
    ])
  })
})
