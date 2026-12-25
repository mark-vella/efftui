import * as Equal from "effect/Equal"
import * as Function from "effect/Function"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import type * as OpenTui from "@effect/ui-opentui/OpenTui"
import type { Viewport } from "@efftui/app/scroll.ts"
import { Pane } from "@efftui/app/state.ts"
import type { CommandKeys } from "@efftui/keymap/command-keys.ts"
import type { Theme } from "@efftui/theme/palette.ts"
import { inside } from "@efftui/ui/layout-budget.ts"
import { overflowHint } from "@efftui/ui/overflow.ts"
import * as Shared from "@efftui/ui/shared.ts"
import { shownLayout, splitPane } from "@efftui/ui/split-pane.ts"
import { safeText, textLine } from "@efftui/ui/text.ts"

import { DebugSession } from "./DebugSession.ts"
import { emptyText } from "./details.ts"
import type { PaneText } from "./details.ts"
import { PanelMessage } from "./panel.ts"
import type { PanelPane } from "./panel.ts"
import * as PauseNotices from "./pause.ts"
import { problemText } from "./problem.ts"
import type { Problem } from "./problem.ts"
import { sessionRows } from "./session-rows.ts"
import { SessionView } from "./session.ts"
import type { SharedSession } from "./shared-session.ts"
import { treeRows } from "./tree-rows.ts"

/** Every debug pane has the same frame: the session above, the tree of the pause below, and the details beside it. */

export const DebugPaneProps = Schema.Struct({ focus: Pane, active: Schema.Boolean })

export const debugPaneReads = {
  theme: Shared.Palette,
  keys: Shared.CommandKeys,
  terminal: Shared.TerminalSize,
  session: DebugSession,
}

type Reads = {
  readonly theme: Theme
  readonly keys: CommandKeys
  readonly terminal: Viewport
  readonly session: SharedSession
}

const sessionProblem = SessionView.match({
  Detached: () => Option.none<Problem>(),
  Attaching: () => Option.none<Problem>(),
  Attached: (attached) => attached.problem,
  Detaching: () => Option.none<Problem>(),
  Failed: () => Option.none<Problem>(),
})

const checkProblem = PauseNotices.PauseNotice.match({
  Detached: () => Option.none<string>(),
  Attaching: () => Option.none<string>(),
  Running: () => Option.none<string>(),
  Reading: () => Option.none<string>(),
  Defect: () => Option.none<string>(),
  Stopped: () => Option.none<string>(),
  Unchecked: (unchecked) => unchecked.problem,
  Detaching: () => Option.none<string>(),
  Failed: () => Option.none<string>(),
})

const sameProblem = (left: Problem, right: Problem) =>
  Option.isSome(left.heldBy) || Option.isSome(right.heldBy)
    ? Equal.equals(left.heldBy, right.heldBy)
    : left.text === right.text

const problemLine = <Msg>(h: OpenTui.H<Msg>, theme: Theme, maybeProblem: Option.Option<string>) =>
  Option.match(maybeProblem, {
    onNone: () => null,
    onSome: (problem) => safeText(h, { fg: theme.error }, problem),
  })

const capturedRows = <Msg>(
  h: OpenTui.H<Msg | PanelMessage>,
  theme: Theme,
  captured: { readonly pane: PanelPane; readonly columns: number; readonly empty: string },
) => {
  const { pane, columns, empty } = captured

  return pane.rows.total === 0
    ? [safeText(h, { fg: theme.textMuted }, empty)]
    : [
        treeRows({ h, theme, rows: pane.window, cursor: pane.cursorInWindow, columns }),
        textLine(h, { fg: theme.textMuted }, overflowHint(pane.rows)),
      ]
}

const paneBody = <Msg>(
  h: OpenTui.H<Msg | PanelMessage>,
  theme: Theme,
  body: {
    readonly pane: PanelPane
    readonly columns: number
    readonly text: PaneText
    readonly notice: PauseNotices.PauseNotice
    readonly problem: Option.Option<string>
  },
) => {
  const { pane, columns, text, notice, problem: maybeProblem } = body

  return Match.value(pane.phase).pipe(
    Match.when("waiting", () => [
      PauseNotices.PauseNotice.guards.Running(notice) && safeText(h, { fg: theme.textMuted }, text.running),
    ]),
    Match.when("capturing", () => [safeText(h, { fg: theme.textMuted }, "Capturing…")]),
    Match.when("unavailable", () => [problemLine(h, theme, maybeProblem)]),
    Match.when("captured", () => [
      problemLine(h, theme, maybeProblem),
      ...capturedRows(h, theme, { pane, columns, empty: emptyText(text, notice) }),
    ]),
    Match.exhaustive,
  )
}

export const debugPane = <Msg>(shown: {
  readonly h: OpenTui.H<Msg | PanelMessage>
  readonly reads: Reads
  readonly title: string
  readonly text: PaneText
  readonly focus: Pane
  readonly pane: PanelPane
  /** A line of this pane's own below the session. */
  readonly note: Option.Option<string>
}) => {
  const { h, title, text, focus, pane, note: maybeNote } = shown
  const { theme, keys, terminal, session } = shown.reads
  const { notice } = session.facts

  const layout = shownLayout(pane.layout, "debug", terminal)
  const { columns } = inside(layout.main, layout.roomy)
  const maybeRefusal = sessionProblem(session.view)

  return splitPane(
    h,
    {
      theme,
      keys,
      title,
      layout,
      focus,
      onResize: (body): Msg | PanelMessage => PanelMessage.ResizedBody({ body }),
      details: pane.details,
      detailsTop: pane.detailsTop,
      detailsCursor: pane.detailsCursor,
    },
    ...sessionRows({ h, theme, keys, columns, session }),
    problemLine(h, theme, problemText(maybeRefusal)),
    problemLine(
      h,
      theme,
      Option.filter(checkProblem(notice), (problem) => !Option.contains(problemText(pane.problem), problem)),
    ),
    ...maybeNote.pipe(
      Option.map((written) => textLine(h, { fg: theme.textMuted }, written)),
      Option.toArray,
    ),
    layout.roomy && h.box.style({ height: 1, flexShrink: 0 }),
    ...(PauseNotices.isSessionless(notice)
      ? []
      : paneBody(h, theme, {
          pane,
          columns,
          text,
          notice,
          problem: pane.problem.pipe(
            Option.filter((problem) => !Option.exists(maybeRefusal, (refusal) => sameProblem(refusal, problem))),
            problemText,
          ),
        })),
  )
}

export const pausedTitle: {
  (notice: PauseNotices.PauseNotice): (title: string) => string
  (title: string, notice: PauseNotices.PauseNotice): string
} = Function.dual(2, (title: string, notice: PauseNotices.PauseNotice): string =>
  PauseNotices.isPaused(notice) ? `${title} · paused fiber` : title,
)
