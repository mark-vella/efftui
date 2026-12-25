import { useAtomSet, useAtomSuspense } from "@effect/atom-react"
import type { Pane } from "@efftui/app/machine.ts"
import type { Theme } from "@efftui/theme/palette.ts"
import { spanCountsAtom } from "@efftui/tracer/atoms.ts"
import { durationText, outcomeOf } from "@efftui/tracer/span-text.ts"
import type { Expansion, Outcome } from "@efftui/tracer/span-text.ts"
import { SafeText } from "@efftui/ui/SafeText.tsx"
import { SplitPane } from "@efftui/ui/SplitPane.tsx"
import { padEndToCells } from "@efftui/ui/display-text.ts"
import { inside } from "@efftui/ui/layout-budget.ts"
import { overflowHint } from "@efftui/ui/overflow.ts"
import { useTheme } from "@efftui/ui/use-theme.ts"

import { tracer, tracerPaneAtom } from "./atoms.ts"
import { summaryLine } from "./rows.ts"
import type { TracerRow } from "./rows.ts"

const markers: Record<Expansion, string> = { collapsed: "▸", expanded: "▾", leaf: "·" }

const outcomeText: Record<Outcome, string> = {
  running: "RUNNING",
  lastSeen: "LAST SEEN",
  succeeded: "OK",
  failed: "FAILED",
  external: "EXTERNAL",
}

const outcomeColor = (theme: Theme, outcome: Outcome) =>
  ({
    running: theme.info,
    lastSeen: theme.warning,
    succeeded: theme.success,
    failed: theme.error,
    external: theme.textMuted,
  })[outcome]

const DURATION_CELLS = 12

const OUTCOME_CELLS = 9

const Row = ({
  row,
  now,
  underCursor,
}: {
  readonly row: TracerRow
  readonly now: bigint
  readonly underCursor: boolean
}) => {
  const theme = useTheme()
  const outcome = outcomeOf(row.status)

  return (
    <box
      height={1}
      flexShrink={0}
      flexDirection="row"
      backgroundColor={underCursor ? theme.selection : theme.background}
    >
      <SafeText flexGrow={1} flexShrink={1} wrapMode="none" truncate fg={theme.text}>
        {`${"  ".repeat(row.depth)}${markers[row.expansion]} ${row.label}`}
      </SafeText>
      <SafeText width={DURATION_CELLS - 1} flexShrink={0} wrapMode="none" truncate fg={theme.text}>
        {durationText(row.status, now)}
      </SafeText>
      <SafeText width={OUTCOME_CELLS + 1} flexShrink={0} wrapMode="none" fg={outcomeColor(theme, outcome)}>
        {` ${outcomeText[outcome]}`}
      </SafeText>
    </box>
  )
}

const NoSpans = () => {
  const theme = useTheme()

  return (
    <box flexDirection="column" flexShrink={0}>
      <SafeText fg={theme.text}>No spans yet.</SafeText>
      <SafeText fg={theme.textMuted}>Spans from every connected app appear here as they start and end.</SafeText>
    </box>
  )
}

const Summary = ({ columns }: { readonly columns: number }) => {
  const theme = useTheme()
  const counts = useAtomSuspense(spanCountsAtom).value

  return (
    <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={theme.textMuted}>
      {summaryLine(counts, columns > 0 ? columns : Number.POSITIVE_INFINITY)}
    </SafeText>
  )
}

export const TracerPane = ({ focus }: { readonly focus: Pane }) => {
  const theme = useTheme()
  const pane = useAtomSuspense(tracerPaneAtom).value
  const send = useAtomSet(tracer.send)
  const { layout } = pane
  const nameCells = Math.max(inside(layout.main, layout.roomy).columns - DURATION_CELLS - OUTCOME_CELLS, 0)

  return (
    <SplitPane
      kind="row"
      title="Tree · newest first"
      layout={layout}
      focus={focus}
      onResize={(body) => send({ type: "VIEWPORT.RESIZED", ...body })}
      details={pane.details}
      detailsTop={pane.detailsTop}
      detailsCursor={pane.detailsCursor}
    >
      <Summary columns={inside(layout.main, layout.roomy).columns} />
      {layout.roomy ? <box height={1} flexShrink={0} /> : null}
      {pane.window.total === 0 ? (
        <NoSpans />
      ) : (
        <>
          <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={theme.textMuted}>
            {`${padEndToCells("Operation", nameCells)}${padEndToCells("Duration", DURATION_CELLS)}Outcome`}
          </SafeText>
          {pane.rows.map((row, index) => (
            <Row key={row.spanId} row={row} now={pane.now} underCursor={index === pane.cursor} />
          ))}
          <box flexGrow={1} />
          <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={theme.textMuted}>
            {overflowHint(pane.window)}
          </SafeText>
        </>
      )}
    </SplitPane>
  )
}
