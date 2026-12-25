import { expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"

import * as Details from "@efftui/ui/details.ts"

import { paneDetails } from "./details.ts"
import type { PaneText } from "./details.ts"
import { startingPanel } from "./panel.ts"
import { CurrentFiber, PauseNotice } from "./pause.ts"
import type { Remedy } from "./problem.ts"

const text: PaneText = {
  title: "Selected service",
  things: "services",
  running: "Pause to inspect the services of the paused fiber.",
  empty: () => ({ title: "No services", reason: "the program paused outside any fiber" }),
}

const failedHints = (remedy: Remedy, heldElsewhere: boolean) => {
  const notice = PauseNotice.cases.Failed.make({ problem: Option.some("the attach failed"), remedy })
  const facts = { notice, current: CurrentFiber.cases.Unread.make({}), heldElsewhere }

  const { full } = paneDetails({
    text,
    context: { ...startingPanel, facts },
    phase: "waiting",
    rowDetails: () => ({ full: [], summary: [] }),
  })

  return Function.pipe(
    full,
    Array.filter(Details.DetailLine.$is("Hint")),
    Array.map((line) => line.text),
  )
}

test("a failed debug session offers Attach only when the remedy is not to follow the message and no other consumer holds the debugger", () => {
  expect([
    failedHints("StartDebuggee", false),
    failedHints("TakeControl", false),
    failedHints("StartDebuggee", true),
    failedHints("TakeControl", true),
    failedHints("FollowMessage", false),
    failedHints("FollowMessage", true),
  ]).toEqual([["Attach"], ["Attach"], [], [], [], []])
})
