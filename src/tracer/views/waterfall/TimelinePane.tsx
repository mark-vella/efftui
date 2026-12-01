import { useAtomSet, useAtomSuspense } from "@effect/atom-react"
import { Option } from "effect"

import type { Pane } from "@efftui/app/machine.ts"
import { useCommandKeys } from "@efftui/keymap/hooks.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import type { Theme } from "@efftui/theme/palette.ts"
import type { Ink } from "@efftui/tracer/bars.ts"
import type { Outcome } from "@efftui/tracer/span-text.ts"
import { padEndToCells } from "@efftui/ui/display-text.ts"
import { overflowHint } from "@efftui/ui/overflow.ts"
import { SafeSpan, SafeText } from "@efftui/ui/SafeText.tsx"
import { SplitPane } from "@efftui/ui/SplitPane.tsx"
import { useTheme } from "@efftui/ui/use-theme.ts"
import { timeline, timelinePaneAtom } from "./atoms.ts"
import { durationCells, fitSummary, outcomeCells } from "./pane.ts"
import type { PaneRow, TimelinePane as TimelinePaneView } from "./pane.ts"
import type { BarTone } from "./TimelineLayout.ts"

const toneColors = (theme: Theme): Record<BarTone, string> => ({
  external: theme.textMuted,
  running: theme.info,
  lastSeen: theme.warning,
  succeeded: theme.success,
  failed: theme.error
})

const outcomeText: Record<Outcome, string> = {
  running: "RUNNING",
  lastSeen: "LAST SEEN",
  succeeded: "OK",
  failed: "FAILED",
  external: "EXTERNAL"
}

const outcomeColor = (theme: Theme, outcome: Outcome) =>
  ({
    running: theme.info,
    lastSeen: theme.warning,
    succeeded: theme.success,
    failed: theme.error,
    external: theme.textMuted
  })[outcome]

const SpanRow = ({ row, nameCells }: { readonly row: PaneRow; readonly nameCells: number }) => {
  const theme = useTheme()
  const background = row.isSelected ? theme.selection : theme.background
  const inks: Record<Ink, string> = { bar: toneColors(theme)[row.tone], row: background }

  return (
    <box height={1} flexShrink={0} flexDirection="row" backgroundColor={background}>
      <SafeText width={nameCells} flexShrink={0} wrapMode="none" truncate fg={theme.text}>
        {row.name}
      </SafeText>
      <SafeText width={durationCells} flexShrink={0} wrapMode="none" truncate fg={theme.text}>
        {row.duration}
      </SafeText>
      <SafeText width={outcomeCells} flexShrink={0} wrapMode="none" fg={outcomeColor(theme, row.outcome)}>
        {outcomeText[row.outcome]}
      </SafeText>
      <SafeText flexShrink={0} wrapMode="none">
        {row.runs.map((run, index) => (
          <SafeSpan key={index} fg={inks[run.fg]} bg={inks[run.bg]}>
            {run.text}
          </SafeSpan>
        ))}
      </SafeText>
    </box>
  )
}

const NoSpans = () => {
  const theme = useTheme()

  return (
    <box flexDirection="column" flexShrink={0}>
      <SafeText fg={theme.text}>No spans yet.</SafeText>
      <SafeText fg={theme.textMuted}>{"Each trace's spans appear here as bars on its own time axis."}</SafeText>
    </box>
  )
}

const Summary = ({ pane }: { readonly pane: TimelinePaneView }) => {
  const theme = useTheme()
  const keys = useCommandKeys(CommandMap.timeline_scope)

  const fitted = fitSummary(
    pane.summary,
    Option.map(keys, (shown) => `${shown} ${pane.scopeAction}`),
    pane.summaryColumns
  )

  return (
    <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={theme.textMuted}>
      {fitted.text}
      {Option.match(
        Option.filter(keys, () => fitted.withHint),
        {
          onNone: () => "",
          onSome: (shown) => (
            <>
              {" · "}
              <SafeSpan fg={theme.accent}>{shown}</SafeSpan>
              {` ${pane.scopeAction}`}
            </>
          )
        }
      )}
    </SafeText>
  )
}

export const TimelinePane = ({ focus }: { readonly focus: Pane }) => {
  const theme = useTheme()
  const pane = useAtomSuspense(timelinePaneAtom).value
  const send = useAtomSet(timeline.send)
  const { layout, columns } = pane

  return (
    <SplitPane
      kind="row"
      title={pane.title}
      layout={layout}
      focus={focus}
      onResize={(body) => send({ type: "VIEWPORT.RESIZED", ...body })}
      details={pane.details}
      detailsTop={pane.detailsTop}
      detailsCursor={pane.detailsCursor}
    >
      <Summary pane={pane} />
      {layout.roomy ? <box height={1} flexShrink={0} /> : null}
      {pane.storeIsEmpty ? (
        <NoSpans />
      ) : (
        <>
          <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={theme.textMuted}>
            {`${padEndToCells("Operation", columns.name)}${padEndToCells("Duration", durationCells)}${padEndToCells("Outcome", outcomeCells)}${pane.ruler}`}
          </SafeText>
          {pane.rows.map((row) => (
            <SpanRow key={row.spanId} row={row} nameCells={columns.name} />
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
