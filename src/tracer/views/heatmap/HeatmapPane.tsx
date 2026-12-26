import * as Array from "effect/Array"
import * as Option from "effect/Option"

import { useAtomSet, useAtomSuspense } from "@effect/atom-react"
import type { Pane } from "@efftui/app/machine.ts"
import type { Theme } from "@efftui/theme/palette.ts"
import { Runs } from "@efftui/ui/Runs.tsx"
import { SafeText } from "@efftui/ui/SafeText.tsx"
import { SplitPane } from "@efftui/ui/SplitPane.tsx"
import { useTheme } from "@efftui/ui/use-theme.ts"

import type { Ink, Segment } from "./HeatmapChart.ts"
import { heatmap, heatmapPaneAtom } from "./atoms.ts"

const inks = (theme: Theme): Record<Ink, string> => ({
  label: theme.textMuted,
  accent: theme.accent,
  axis: theme.border,
  density: theme.primary,
  row: theme.background,
})

const ChartRow = ({ segments }: { readonly segments: ReadonlyArray<Segment> }) => {
  const colors = inks(useTheme())

  return (
    <box height={1} flexShrink={0}>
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
      <SafeText fg={theme.text}>No ended spans yet.</SafeText>
      <SafeText fg={theme.textMuted}>Each span lands in a cell here by when it ended and how long it took.</SafeText>
    </box>
  )
}

export const HeatmapPane = ({ focus }: { readonly focus: Pane }) => {
  const theme = useTheme()
  const pane = useAtomSuspense(heatmapPaneAtom).value
  const send = useAtomSet(heatmap.send)

  return (
    <SplitPane
      kind="cell"
      title="Heatmap · duration over time"
      layout={pane.layout}
      focus={focus}
      onResize={(body) => send({ type: "VIEWPORT.RESIZED", ...body })}
      details={pane.details}
      detailsTop={pane.detailsTop}
      detailsCursor={Option.none()}
    >
      <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={theme.textMuted}>
        {`${pane.scope} · rows are duration bands (lower, upper]`}
      </SafeText>
      {pane.layout.roomy ? <box height={1} flexShrink={0} /> : null}
      {pane.chart.length === 0 ? (
        <NoSpans />
      ) : (
        Array.map(pane.chart, (numbered) => <ChartRow key={numbered.line} segments={numbered.value} />)
      )}
      {pane.layout.roomy && pane.footer.length === 2 ? (
        <>
          <box flexGrow={1} />
          <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={theme.text}>
            {pane.footer[0]}
          </SafeText>
          <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={theme.textMuted}>
            {pane.footer[1]}
          </SafeText>
        </>
      ) : null}
    </SplitPane>
  )
}
