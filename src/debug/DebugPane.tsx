import * as Equal from "effect/Equal"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import type { ReactNode } from "react"

import { useAtomSuspense } from "@effect/atom-react"
import type { Pane } from "@efftui/app/machine.ts"
import type { Viewport } from "@efftui/app/scroll.ts"
import { ProblemLine } from "@efftui/ui/ProblemLine.tsx"
import { SplitPane, useShownLayout } from "@efftui/ui/SplitPane.tsx"
import { inside } from "@efftui/ui/layout-budget.ts"

import { PanelBody } from "./PanelBody.tsx"
import { ControlNotice, SessionNotice } from "./SessionNotice.tsx"
import { debuggerStatusAtom, foreignClaimsAtom, heldElsewhereAtom, pauseNoticeAtom, sessionViewAtom } from "./atoms.ts"
import { emptyText } from "./details.ts"
import type { PaneText } from "./details.ts"
import type { PanelPane } from "./panel.ts"
import { isPaused, isSessionless, PauseNotice } from "./pause.ts"
import { problemText } from "./problem.ts"
import type { Problem } from "./problem.ts"
import { SessionView } from "./session.ts"

type PanelEvent =
  | { readonly type: "TREE.RESIZED"; readonly rows: number }
  | ({ readonly type: "VIEWPORT.RESIZED" } & Viewport)

const sessionProblem = SessionView.match({
  Detached: () => Option.none<Problem>(),
  Attaching: () => Option.none<Problem>(),
  Attached: ({ problem }) => problem,
  Detaching: () => Option.none<Problem>(),
  Failed: () => Option.none<Problem>(),
})

const sameProblem = (left: Problem, right: Problem) =>
  Option.isSome(left.heldBy) || Option.isSome(right.heldBy)
    ? Equal.equals(left.heldBy, right.heldBy)
    : left.text === right.text

const checkProblem = PauseNotice.match({
  Detached: () => Option.none<string>(),
  Attaching: () => Option.none<string>(),
  Running: () => Option.none<string>(),
  Reading: () => Option.none<string>(),
  Defect: () => Option.none<string>(),
  Stopped: () => Option.none<string>(),
  Unchecked: ({ problem }) => problem,
  Detaching: () => Option.none<string>(),
  Failed: () => Option.none<string>(),
})

const runningText = (text: PaneText, notice: PauseNotice) => (PauseNotice.guards.Running(notice) ? text.running : "")

export const DebugPane = ({
  title,
  text,
  focus,
  pane,
  send,
  notices,
}: {
  readonly title: string
  readonly text: PaneText
  readonly focus: Pane
  readonly pane: PanelPane
  readonly send: (event: PanelEvent) => void
  readonly notices?: ReactNode
}) => {
  const notice = useAtomSuspense(pauseNoticeAtom).value
  const session = useAtomSuspense(sessionViewAtom).value
  const status = useAtomSuspense(debuggerStatusAtom).value
  const claims = useAtomSuspense(foreignClaimsAtom).value
  const held = useAtomSuspense(heldElsewhereAtom).value
  const layout = useShownLayout(pane.layout, "debug")
  const { columns } = inside(layout.main, layout.roomy)
  const refusal = sessionProblem(session)

  return (
    <SplitPane
      kind="debug"
      title={title}
      layout={pane.layout}
      focus={focus}
      onResize={(body) => send({ type: "VIEWPORT.RESIZED", ...body })}
      details={pane.details}
      detailsTop={pane.detailsTop}
      detailsCursor={pane.detailsCursor}
    >
      <SessionNotice notice={notice} held={held} columns={columns} />
      <ControlNotice status={status} claims={claims} columns={columns} />
      <ProblemLine problem={problemText(refusal)} />
      <ProblemLine
        problem={Option.filter(checkProblem(notice), (problem) => !Option.contains(problemText(pane.problem), problem))}
      />
      {notices}
      {layout.roomy ? <box height={1} flexShrink={0} /> : null}
      {isSessionless(notice) ? null : (
        <PanelBody
          pane={{
            ...pane,
            problem: Option.filter(
              pane.problem,
              (shown) => !Option.exists(refusal, (refused) => sameProblem(refused, shown)),
            ),
          }}
          columns={columns}
          waiting={runningText(text, notice)}
          empty={emptyText(text, notice)}
          onResize={(rows) => send({ type: "TREE.RESIZED", rows })}
        />
      )}
    </SplitPane>
  )
}

export const pausedTitle: {
  (notice: PauseNotice): (title: string) => string
  (title: string, notice: PauseNotice): string
} = Function.dual(2, (title: string, notice: PauseNotice): string =>
  isPaused(notice) ? `${title} · paused fiber` : title,
)
