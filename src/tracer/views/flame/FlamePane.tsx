import * as Array from "effect/Array"
import * as Option from "effect/Option"

import { useAtomSet, useAtomSuspense } from "@effect/atom-react"
import type { Pane } from "@efftui/app/machine.ts"
import { useCommandKeys } from "@efftui/keymap/hooks.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import { Runs } from "@efftui/ui/Runs.tsx"
import { SafeSpan, SafeText } from "@efftui/ui/SafeText.tsx"
import { SplitPane } from "@efftui/ui/SplitPane.tsx"
import { cellWidth } from "@efftui/ui/display-text.ts"
import { useTheme } from "@efftui/ui/use-theme.ts"

import type { FlameRun } from "./FlameLayout.ts"
import { flame, flamePaneAtom } from "./atoms.ts"
import { flameInks } from "./inks.ts"

const blankRuns = (runs: ReadonlyArray<FlameRun>): ReadonlyArray<FlameRun> =>
  runs.map((run) => ({ ...run, text: " ".repeat(cellWidth(run.text)) }))

const RunLine = ({ runs }: { readonly runs: ReadonlyArray<FlameRun> }) => {
  const inks = flameInks(useTheme())

  return (
    <box height={1} flexShrink={0}>
      <SafeText wrapMode="none" truncate>
        <Runs
          runs={runs}
          style={(run) => {
            const { fg, bg, mark, attributes } = inks[run.fill]

            return { fg: run.ink === "error" ? mark : fg, bg, attributes }
          }}
        />
      </SafeText>
    </box>
  )
}

const Block = ({ runs, rows }: { readonly runs: ReadonlyArray<FlameRun>; readonly rows: 1 | 2 }) => (
  <box height={rows} flexShrink={0} flexDirection="column">
    <RunLine runs={runs} />
    {rows === 2 ? <RunLine runs={blankRuns(runs)} /> : null}
  </box>
)

const NoSpans = () => {
  const theme = useTheme()

  return (
    <box flexDirection="column" flexShrink={0}>
      <SafeText fg={theme.text}>No spans yet.</SafeText>
      <SafeText fg={theme.textMuted}>Spans merge here by their path of names, the longest first.</SafeText>
    </box>
  )
}

const Footer = ({ depth, roomy }: { readonly depth: string; readonly roomy: boolean }) => {
  const theme = useTheme()
  const zoomKeys = useCommandKeys(CommandMap.flame_zoom)

  return (
    <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={theme.textMuted}>
      {`${depth} · red tint or ▌ = some failed · + not ended`}
      {zoomKeys.pipe(
        Option.filter(() => roomy),
        Option.match({
          onNone: () => "",
          onSome: (keys) => (
            <>
              {" · "}
              <SafeSpan fg={theme.accent}>{keys}</SafeSpan>
              {" zooms the selected box"}
            </>
          ),
        }),
      )}
    </SafeText>
  )
}

export const FlamePane = ({ focus }: { readonly focus: Pane }) => {
  const theme = useTheme()
  const pane = useAtomSuspense(flamePaneAtom).value
  const send = useAtomSet(flame.send)
  const { graph } = pane

  return (
    <SplitPane
      kind="flame"
      title={pane.title}
      layout={pane.layout}
      focus={focus}
      onResize={(body) => send({ type: "VIEWPORT.RESIZED", ...body })}
      details={pane.details}
      detailsTop={pane.detailsTop}
      detailsCursor={Option.none()}
    >
      {pane.storeIsEmpty ? (
        <NoSpans />
      ) : (
        <>
          {graph.summary ? (
            <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={theme.textMuted}>
              {pane.summary}
            </SafeText>
          ) : null}
          {graph.blanks ? <box height={1} flexShrink={0} /> : null}
          {Array.map(pane.rows, (row) => (
            <Block key={row.depth} runs={row.runs} rows={graph.blockRows} />
          ))}
          <box flexGrow={1} />
          {graph.blanks ? <box height={1} flexShrink={0} /> : null}
          <Footer depth={pane.depth} roomy={pane.layout.roomy} />
        </>
      )}
    </SplitPane>
  )
}
