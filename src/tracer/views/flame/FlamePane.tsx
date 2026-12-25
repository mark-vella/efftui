import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Record from "effect/Record"

import { useAtomSet, useAtomSuspense } from "@effect/atom-react"
import type { Pane } from "@efftui/app/machine.ts"
import { useCommandKeys } from "@efftui/keymap/hooks.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import { contrast, luminance } from "@efftui/theme/contrast.ts"
import type { Theme } from "@efftui/theme/palette.ts"
import { Runs } from "@efftui/ui/Runs.tsx"
import { SafeSpan, SafeText } from "@efftui/ui/SafeText.tsx"
import { SplitPane } from "@efftui/ui/SplitPane.tsx"
import { cellWidth } from "@efftui/ui/display-text.ts"
import { useTheme } from "@efftui/ui/use-theme.ts"
import { RGBA, rgbToHex, TextAttributes } from "@opentui/core"

import type { BoxFill, FlameRun } from "./FlameLayout.ts"
import { flame, flamePaneAtom } from "./atoms.ts"

type Ink = {
  readonly fg: string
  readonly bg: string
  readonly mark: string
  readonly attributes: number
}

const tint = (color: string, background: string, amount: number) => {
  const [red, green, blue] = RGBA.fromHex(color).toInts()
  const [underRed, underGreen, underBlue] = RGBA.fromHex(background).toInts()
  const channel = (over: number, under: number) => Math.round(amount * over + (1 - amount) * under)

  return rgbToHex(RGBA.fromInts(channel(red, underRed), channel(green, underGreen), channel(blue, underBlue)))
}

const readableContrast = 4.5

const tintSteps = 50

const readableTint = (theme: Theme, color: string, preferred: number) =>
  Option.getOrElse(
    Array.findFirst(
      Array.map(Array.range(0, Math.round(preferred * tintSteps)), (step) =>
        tint(color, theme.background, preferred - step / tintSteps),
      ),
      (fill) => contrast(theme.text, fill) >= readableContrast,
    ),
    () => theme.background,
  )

const markContrast = 3

const plain = TextAttributes.NONE

const readableMark = (theme: Theme, ink: Omit<Ink, "mark">) =>
  Option.getOrElse(
    Array.findFirst(
      Array.map(Array.range(0, tintSteps), (step) => tint(theme.error, ink.fg, 1 - step / tintSteps)),
      (mark) => contrast(mark, ink.bg) >= markContrast,
    ),
    () => ink.fg,
  )

export const flameInks: (theme: Theme) => Record<BoxFill, Ink> = Function.memoize((theme: Theme) => {
  const light = luminance(theme.background) > 0.5

  const inks: Record<BoxFill, Omit<Ink, "mark">> = {
    frame: { fg: theme.text, bg: readableTint(theme, theme.warning, light ? 0.3 : 0.35), attributes: plain },
    box: { fg: theme.text, bg: readableTint(theme, theme.info, light ? 0.25 : 0.32), attributes: plain },
    failed: { fg: theme.text, bg: readableTint(theme, theme.error, light ? 0.3 : 0.38), attributes: plain },
    selected: {
      fg: light ? theme.background : theme.text,
      bg: light ? theme.accent : theme.selection,
      attributes: TextAttributes.BOLD,
    },
    aboveZoom: { fg: theme.textMuted, bg: theme.backgroundPanel, attributes: plain },
    gap: { fg: theme.text, bg: theme.background, attributes: plain },
  }

  return Record.map(inks, (ink) => ({ ...ink, mark: readableMark(theme, ink) }))
})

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
