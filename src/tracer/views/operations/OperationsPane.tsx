import * as Array from "effect/Array"
import * as Option from "effect/Option"

import { useAtomSet, useAtomSuspense } from "@effect/atom-react"
import type { Pane } from "@efftui/app/machine.ts"
import type { Theme } from "@efftui/theme/palette.ts"
import { Runs } from "@efftui/ui/Runs.tsx"
import { SafeText } from "@efftui/ui/SafeText.tsx"
import { SplitPane } from "@efftui/ui/SplitPane.tsx"
import { plural } from "@efftui/ui/display-text.ts"
import { overflowHint } from "@efftui/ui/overflow.ts"
import { useTheme } from "@efftui/ui/use-theme.ts"

import type { Ink, Segment } from "./OperationsTable.ts"
import { operations, operationsPaneAtom } from "./atoms.ts"
import type { OperationsPane as OperationsPaneView } from "./pane.ts"

const inks = (theme: Theme, row: string): Record<Ink, string> => ({
  text: theme.text,
  muted: theme.textMuted,
  accent: theme.accent,
  error: theme.error,
  running: theme.info,
  bar: theme.primary,
  row,
})

const Segments = ({
  segments,
  background,
}: {
  readonly segments: ReadonlyArray<Segment>
  readonly background: string
}) => {
  const colors = inks(useTheme(), background)

  return (
    <box height={1} flexShrink={0} backgroundColor={background}>
      <SafeText wrapMode="none" truncate>
        <Runs runs={segments} style={(segment) => ({ fg: colors[segment.fg], bg: colors[segment.bg] })} />
      </SafeText>
    </box>
  )
}

const NoSpans = () => {
  const theme = useTheme()

  return (
    <box flexDirection="column" flexShrink={0}>
      <SafeText fg={theme.text}>No spans yet.</SafeText>
      <SafeText fg={theme.textMuted}>Each span name gets a row of counts, error rates and latencies here.</SafeText>
    </box>
  )
}

const summaryText = (pane: OperationsPaneView) =>
  Array.join(
    [plural(pane.operationCount, "name"), plural(pane.spanCount, "span"), pane.sortLabel, pane.columnNotes],
    " · ",
  )

export const OperationsPane = ({ focus }: { readonly focus: Pane }) => {
  const theme = useTheme()
  const pane = useAtomSuspense(operationsPaneAtom).value
  const send = useAtomSet(operations.send)

  return (
    <SplitPane
      kind="row"
      title="Operations · by span name"
      layout={pane.layout}
      focus={focus}
      onResize={(body) => send({ type: "VIEWPORT.RESIZED", ...body })}
      details={pane.details}
      detailsTop={pane.detailsTop}
      detailsCursor={Option.none()}
    >
      <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={theme.textMuted}>
        {summaryText(pane)}
      </SafeText>
      {pane.layout.roomy ? <box height={1} flexShrink={0} /> : null}
      {pane.window.total === 0 ? (
        <NoSpans />
      ) : (
        <>
          <Segments segments={pane.header} background={theme.background} />
          {Array.map(pane.rows, (row, index) => (
            <Segments
              key={row.name}
              segments={row.segments}
              background={index === pane.cursor ? theme.selection : theme.background}
            />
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
