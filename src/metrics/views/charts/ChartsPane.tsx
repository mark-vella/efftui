import * as Array from "effect/Array"
import type * as Data from "effect/Data"
import * as Option from "effect/Option"

import { useAtomSet, useAtomSuspense } from "@effect/atom-react"
import type { Pane } from "@efftui/app/machine.ts"
import { MetricsSummary } from "@efftui/metrics/MetricsSummary.tsx"
import { NoMetrics } from "@efftui/metrics/NoMetrics.tsx"
import { run } from "@efftui/metrics/Run.ts"
import type { Row } from "@efftui/metrics/Run.ts"
import { RunsLine } from "@efftui/metrics/RunsLine.tsx"
import { metricsSection } from "@efftui/metrics/atoms.ts"
import { SafeText } from "@efftui/ui/SafeText.tsx"
import { cellWidth } from "@efftui/ui/display-text.ts"
import { paneFrame } from "@efftui/ui/frame.ts"
import { chartsSplit, ChartsSplit, headerRows, inside } from "@efftui/ui/layout-budget.ts"
import { numberLines } from "@efftui/ui/numbered-lines.ts"
import { overflowHint } from "@efftui/ui/overflow.ts"
import { useTheme } from "@efftui/ui/use-theme.ts"
import type { BoxRenderable } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/react"

import { chartsPaneAtom } from "./atoms.ts"
import type { ChartDetails, ChartsPane as ChartsPaneView } from "./pane.ts"

const statusRows = 1

const legends = [
  "C counter · G gauge · H histogram · S summary · F frequency",
  "C counter G gauge H histogram S summary F frequency",
  "C count · G gauge · H hist · S summary · F freq",
] as const

const legendFor = (columns: number) =>
  Option.getOrElse(
    Array.findFirst(legends, (legend) => cellWidth(legend) <= columns),
    () => legends[2],
  )

const noMetricNote = "Each metric gets a sparkline here, and the selected one its charts."

const Lines = ({ rows }: { readonly rows: ReadonlyArray<Row> }) => (
  <>
    {Array.map(numberLines(rows), (numbered) => (
      <RunsLine key={numbered.line} row={numbered.value} />
    ))}
  </>
)

const ListRows = ({ pane }: { readonly pane: ChartsPaneView }) => {
  const theme = useTheme()

  return pane.window.total === 0 ? (
    <NoMetrics status={pane.summary.status} note={noMetricNote} />
  ) : (
    <>
      {Array.map(pane.list, (listed, index) => (
        <RunsLine
          key={listed.key}
          row={listed.row}
          background={index === pane.cursor ? theme.selection : theme.background}
        />
      ))}
    </>
  )
}

const NoSelection = () => {
  const theme = useTheme()

  return <SafeText fg={theme.textMuted}>No metric selected.</SafeText>
}

const Beside = ({
  pane,
  layout,
  focus,
}: {
  readonly pane: ChartsPaneView
  readonly layout: Data.TaggedEnum.Value<ChartsSplit, "Beside">
  readonly focus: Pane
}) => {
  const theme = useTheme()
  const padding = layout.roomy ? 1 : 0
  const listArea = inside(layout.list, layout.roomy)

  return (
    <>
      <box
        width={layout.list.columns}
        height={layout.list.rows}
        flexShrink={0}
        flexDirection="column"
        paddingX={padding}
        overflow="hidden"
        {...paneFrame(theme, "Metrics · sparkline per series", focus === "main")}
      >
        <MetricsSummary summary={pane.summary} columns={listArea.columns} />
        {layout.roomy ? <box height={1} flexShrink={0} /> : null}
        <ListRows pane={pane} />
        <box flexGrow={1} />
        {pane.window.total === 0 ? null : (
          <>
            <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={theme.textMuted}>
              {legendFor(listArea.columns)}
            </SafeText>
            <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={theme.textMuted}>
              {overflowHint(pane.window)}
            </SafeText>
          </>
        )}
      </box>
      <box
        width={layout.details.columns}
        height={layout.details.rows}
        flexShrink={0}
        flexDirection="column"
        paddingX={padding}
        overflow="hidden"
        {...paneFrame(
          theme,
          Option.match(pane.details, { onNone: () => "Selected metric", onSome: (details) => details.title }),
          focus === "details",
        )}
      >
        {Option.match(pane.details, {
          onNone: () => <NoSelection />,
          onSome: (details) => <Lines rows={[...details.header, ...details.distribution, ...details.history]} />,
        })}
      </box>
    </>
  )
}

const stackedTitle = (pane: ChartsPaneView) =>
  pane.window.total === 0 ? "Metrics" : `Metrics · ${overflowHint(pane.window)}`

const Stacked = ({
  pane,
  layout,
  focus,
}: {
  readonly pane: ChartsPaneView
  readonly layout: Data.TaggedEnum.Value<ChartsSplit, "Stacked">
  readonly focus: Pane
}) => {
  const theme = useTheme()
  const focused = focus === "details"

  const panel = (title: string, width: number, rows: ReadonlyArray<Row>) => (
    <box
      width={width}
      height={layout.distribution.rows}
      flexShrink={0}
      flexDirection="column"
      overflow="hidden"
      {...paneFrame(theme, title, focused)}
    >
      <Lines rows={rows} />
    </box>
  )

  const details = (chosen: ChartDetails) => (
    <>
      {panel(chosen.title, layout.distribution.columns, [...chosen.header, ...chosen.distribution])}
      {panel("History", layout.history.columns, chosen.history)}
    </>
  )

  return (
    <>
      <box
        width={layout.list.columns}
        height={layout.list.rows}
        flexShrink={0}
        flexDirection="column"
        overflow="hidden"
        {...paneFrame(theme, stackedTitle(pane), focus === "main")}
      >
        {pane.window.total === 0 ? (
          <MetricsSummary summary={pane.summary} columns={inside(layout.list, false).columns} />
        ) : null}
        <ListRows pane={pane} />
      </box>
      <box flexDirection="row" flexShrink={0}>
        {Option.match(pane.details, {
          onNone: () => (
            <>
              {panel("Selected metric", layout.distribution.columns, [[run("No metric selected.", "muted")]])}
              {panel("History", layout.history.columns, [])}
            </>
          ),
          onSome: details,
        })}
      </box>
    </>
  )
}

const splitPanels = (pane: ChartsPaneView, layout: ChartsSplit, focus: Pane) =>
  ChartsSplit.$match(layout, {
    Beside: (beside) => <Beside pane={pane} layout={beside} focus={focus} />,
    Stacked: (stacked) => <Stacked pane={pane} layout={stacked} focus={focus} />,
  })

export const ChartsPane = ({ focus }: { readonly focus: Pane }) => {
  const pane = useAtomSuspense(chartsPaneAtom).value
  const send = useAtomSet(metricsSection.send)
  const terminal = useTerminalDimensions()

  const layout = ChartsSplit.$match(pane.layout, {
    Beside: ({ list }) => list.columns > 0,
    Stacked: ({ list }) => list.columns > 0,
  })
    ? pane.layout
    : chartsSplit({ columns: terminal.width, rows: Math.max(terminal.height - headerRows - statusRows, 0) })

  return (
    <box
      flexGrow={1}
      flexDirection={ChartsSplit.$is("Beside")(layout) ? "row" : "column"}
      overflow="hidden"
      onSizeChange={function (this: BoxRenderable) {
        send({ type: "VIEWPORT.RESIZED", columns: this.width, rows: this.height })
      }}
    >
      {splitPanels(pane, layout, focus)}
    </box>
  )
}
