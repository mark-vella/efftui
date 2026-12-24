import * as Match from "effect/Match"

import { ProblemLine } from "@efftui/ui/ProblemLine.tsx"
import { SafeText } from "@efftui/ui/SafeText.tsx"
import { overflowHint } from "@efftui/ui/overflow.ts"
import { useTheme } from "@efftui/ui/use-theme.ts"

import { TreeRows } from "./TreeRows.tsx"
import type { PanelPane } from "./panel.ts"
import { problemText } from "./problem.ts"

type PanelBodyProps = {
  readonly pane: PanelPane
  readonly columns: number
  readonly waiting: string
  readonly empty: string
  readonly onResize: (rows: number) => void
}

const Note = ({ text }: { readonly text: string }) => {
  const theme = useTheme()

  return <SafeText fg={theme.textMuted}>{text}</SafeText>
}

const Captured = ({ pane, columns, empty, onResize }: Omit<PanelBodyProps, "waiting">) => {
  const theme = useTheme()

  return (
    <>
      <ProblemLine problem={problemText(pane.problem)} />
      {pane.rows.total === 0 ? (
        <Note text={empty} />
      ) : (
        <>
          <TreeRows rows={pane.window} cursor={pane.cursorInWindow} columns={columns} onResize={onResize} />
          <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={theme.textMuted}>
            {overflowHint(pane.rows)}
          </SafeText>
        </>
      )}
    </>
  )
}

export const PanelBody = (props: PanelBodyProps) =>
  Match.value(props.pane.phase).pipe(
    Match.when("waiting", () => (props.waiting === "" ? null : <Note text={props.waiting} />)),
    Match.when("capturing", () => <Note text="Capturing…" />),
    Match.when("unavailable", () => <ProblemLine problem={problemText(props.pane.problem)} />),
    Match.when("captured", () => <Captured {...props} />),
    Match.exhaustive,
  )
