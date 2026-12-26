import * as Array from "effect/Array"
import * as Option from "effect/Option"
import * as Record from "effect/Record"

import type * as OpenTui from "@effect/ui-opentui/OpenTui"
import type { CommandKeys } from "@efftui/keymap/command-keys.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import type { Theme } from "@efftui/theme/palette.ts"
import { safeText, textLine } from "@efftui/ui/text.ts"

import type { Ink, Row } from "./Run.ts"
import type { PollingSummary } from "./facts.ts"
import { PollingStatus } from "./polling.ts"
import * as Provenance from "./provenance.ts"
import { fittingByPriority } from "./text.ts"

const inks = (theme: Theme): Record<Ink, string> => ({
  text: theme.text,
  muted: theme.textMuted,
  heading: theme.primary,
  kind: theme.primary,
  line: theme.info,
  secondLine: theme.accent,
  bar: theme.primary,
})

/** One row of a chart, a list or a tree, each run in the colour its ink names. */
export const runsLine = <Msg>(line: {
  readonly h: OpenTui.H<Msg>
  readonly theme: Theme
  readonly row: Row
  readonly selected: boolean
}) => {
  const { h, theme } = line
  const colors = inks(theme)

  return h.box
    .style({ height: 1, flexShrink: 0, backgroundColor: line.selected ? theme.selection : theme.background })
    .children(
      safeText(
        h,
        { wrapMode: "none", truncate: true },
        ...Array.map(line.row, (run) => ({ text: run.text, fg: colors[run.ink] })),
      ),
    )
}

const noMetricsText = PollingStatus.match({
  Idle: () => "Select a connected client in the Clients pane.",
  Polling: () => "No metrics reported yet.",
  Stalled: () => "The client has not answered the metrics request.",
  Paused: () => "Metrics cleared.",
})

/** Why there are no metrics to show, over `note` while the client still answers. */
export const noMetrics = <Msg>(empty: {
  readonly h: OpenTui.H<Msg>
  readonly theme: Theme
  readonly status: PollingStatus
  readonly note: string
}) => {
  const { h, theme, status } = empty

  return h.box
    .style({ flexDirection: "column", flexShrink: 0 })
    .children(
      safeText(h, { fg: theme.text }, noMetricsText(status)),
      safeText(
        h,
        { fg: theme.textMuted },
        PollingStatus.guards.Stalled(status)
          ? "Waiting for that reply. Check that your app is still running."
          : empty.note,
      ),
    )
}

type Segment = {
  readonly text: string
  readonly fg: string
  readonly priority: number
}

const stateSegment = (theme: Theme, keys: CommandKeys): ((freshness: Provenance.Freshness) => Segment) =>
  Provenance.Freshness.$match({
    Idle: () => ({ text: "Idle - no active client", fg: theme.textMuted, priority: 0 }),
    Paused: () => ({
      text: Option.match(Record.get(keys, CommandMap.metrics_resume), {
        onNone: () => "Paused",
        onSome: (resumeKeys) => `Paused - press ${resumeKeys} to resume`,
      }),
      fg: theme.warning,
      priority: 0,
    }),
    Waiting: () => ({ text: "Polling - waiting for the first reply", fg: theme.info, priority: 0 }),
    Live: () => ({ text: "Polling", fg: theme.success, priority: 0 }),
    Stalled: (stalled) => ({
      text: `Stalled - ${Provenance.stalledText(stalled.sinceLastReply)}`,
      fg: theme.warning,
      priority: 0,
    }),
  })

/** What is polled, how often and since when, on one row that drops what matters least when `columns` runs out. */
export const metricsSummary = <Msg>(shown: {
  readonly h: OpenTui.H<Msg>
  readonly theme: Theme
  readonly keys: CommandKeys
  readonly summary: PollingSummary
  readonly columns: number
}) => {
  const { theme, summary } = shown

  const segments: ReadonlyArray<Segment> = [
    stateSegment(theme, shown.keys)(summary.freshness),
    ...summary.client.pipe(
      Option.map((name) => ({ text: name, fg: theme.text, priority: 4 })),
      Option.toArray,
    ),
    { text: `${summary.series} series`, fg: theme.textMuted, priority: 3 },
    { text: Provenance.intervalText(summary.interval), fg: theme.textMuted, priority: 2 },
    ...summary.lastPoll.pipe(
      Provenance.lastPollText,
      Array.map((text) => ({ text, fg: theme.textMuted, priority: 1 })),
    ),
  ]

  return textLine(
    shown.h,
    { fg: theme.textMuted },
    ...Array.map(fittingByPriority(segments, shown.columns), (segment, index) => ({
      text: `${index === 0 ? "" : " · "}${segment.text}`,
      fg: segment.fg,
    })),
  )
}
