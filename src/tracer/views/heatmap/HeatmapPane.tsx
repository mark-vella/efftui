import { useAtomSet, useAtomSuspense } from "@effect/atom-react"
import { Option } from "effect"

import type { Pane } from "@efftui/app/machine.ts"
import type { Theme } from "@efftui/theme/palette.ts"
import { SafeSpan, SafeText } from "@efftui/ui/SafeText.tsx"
import { SplitPane } from "@efftui/ui/SplitPane.tsx"
import { useTheme } from "@efftui/ui/use-theme.ts"
import { heatmap, heatmapPaneAtom } from "./atoms.ts"
import type { Ink, Segment } from "./HeatmapChart.ts"

const inks = (theme: Theme): Record<Ink, string> => ({
  label: theme.textMuted,
  accent: theme.accent,
  axis: theme.border,
  density: theme.primary,
  row: theme.background
})

const ChartRow = ({ segments }: { readonly segments: ReadonlyArray<Segment> }) => {
  const colors = inks(useTheme())

  return (
    <box height={1} flexShrink={0}>
      <SafeText wrapMode="none" truncate>
        {segments.map((segment, index) => (
          <SafeSpan key={index} fg={colors[segment.fg]} bg={colors[segment.bg]}>
            {segment.text}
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
        pane.chart.map((segments, index) => <ChartRow key={index} segments={segments} />)
      )}
      {pane.layout.roomy && pane.chart.length > 0 ? (
        <>
          <box flexGrow={1} />
          {pane.footer.map((line, index) => (
            <SafeText
              key={index}
              height={1}
              flexShrink={0}
              wrapMode="none"
              truncate
              fg={index === 0 ? theme.text : theme.textMuted}
            >
              {line}
            </SafeText>
          ))}
        </>
      ) : null}
    </SplitPane>
  )
}
