import { useAtomSet, useAtomSuspense } from "@effect/atom-react"
import type { Pane } from "@efftui/app/machine.ts"
import { MetricsSummary } from "@efftui/metrics/MetricsSummary.tsx"
import { NoMetrics } from "@efftui/metrics/NoMetrics.tsx"
import { RunsLine } from "@efftui/metrics/RunsLine.tsx"
import { metricsSection } from "@efftui/metrics/atoms.ts"
import { TreeRow } from "@efftui/metrics/tree.ts"
import { SafeText } from "@efftui/ui/SafeText.tsx"
import { SplitPane } from "@efftui/ui/SplitPane.tsx"
import { inside } from "@efftui/ui/layout-budget.ts"
import { overflowHint } from "@efftui/ui/overflow.ts"
import { useTheme } from "@efftui/ui/use-theme.ts"

import { metricsTreePaneAtom } from "./atoms.ts"
import { treeLine } from "./pane.ts"

const rowKey = TreeRow.$match({
  Metric: ({ view }) => view.key,
  Detail: ({ key, detail, ordinal }) => `${key}/${detail.label}/${ordinal}`,
})

export const MetricsPane = ({ focus }: { readonly focus: Pane }) => {
  const theme = useTheme()
  const pane = useAtomSuspense(metricsTreePaneAtom).value
  const send = useAtomSet(metricsSection.send)
  const { columns } = inside(pane.layout.main, pane.layout.roomy)

  return (
    <SplitPane
      kind="row"
      title="Metrics · Tree"
      layout={pane.layout}
      focus={focus}
      onResize={(body) => send({ type: "VIEWPORT.RESIZED", ...body })}
      details={pane.details}
      detailsTop={pane.detailsTop}
      detailsCursor={pane.detailsCursor}
    >
      <MetricsSummary summary={pane.summary} columns={columns} />
      {pane.layout.roomy ? <box height={1} flexShrink={0} /> : null}
      {pane.window.total === 0 ? (
        <NoMetrics status={pane.summary.status} note="Each series gets a row here, with its latest value." />
      ) : (
        <>
          {pane.rows.map((row, index) => (
            <RunsLine
              key={rowKey(row)}
              row={treeLine(row, columns, pane.names)}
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
