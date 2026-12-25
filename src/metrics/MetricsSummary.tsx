import * as Array from "effect/Array"
import * as Option from "effect/Option"

import { useCommandKeys } from "@efftui/keymap/hooks.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import type { Theme } from "@efftui/theme/palette.ts"
import { Runs } from "@efftui/ui/Runs.tsx"
import { SafeText } from "@efftui/ui/SafeText.tsx"
import { useTheme } from "@efftui/ui/use-theme.ts"

import type { PollingSummary } from "./facts.ts"
import { Freshness, intervalText, lastPollText, stalledText } from "./provenance.ts"
import { fittingByPriority } from "./text.ts"

type Segment = {
  readonly text: string
  readonly color: string
  readonly priority: number
}

const pausedText = (resumeKeys: Option.Option<string>) =>
  Option.match(resumeKeys, {
    onNone: () => "Paused",
    onSome: (keys) => `Paused - press ${keys} to resume`,
  })

const stateSegment = (theme: Theme, resumeKeys: Option.Option<string>) =>
  Freshness.$match({
    Idle: (): Segment => ({ text: "Idle - no active client", color: theme.textMuted, priority: 0 }),
    Paused: (): Segment => ({ text: pausedText(resumeKeys), color: theme.warning, priority: 0 }),
    Waiting: (): Segment => ({ text: "Polling - waiting for the first reply", color: theme.info, priority: 0 }),
    Live: (): Segment => ({ text: "Polling", color: theme.success, priority: 0 }),
    Stalled: ({ sinceLastReply }): Segment => ({
      text: `Stalled - ${stalledText(sinceLastReply)}`,
      color: theme.warning,
      priority: 0,
    }),
  })

const separator = " · "

export const MetricsSummary = ({
  summary,
  columns,
}: {
  readonly summary: PollingSummary
  readonly columns: number
}) => {
  const theme = useTheme()
  const resumeKeys = useCommandKeys(CommandMap.metrics_resume)

  const segments: ReadonlyArray<Segment> = [
    stateSegment(theme, resumeKeys)(summary.freshness),
    ...summary.client.pipe(
      Option.map((name) => ({ text: name, color: theme.text, priority: 4 })),
      Option.toArray,
    ),
    { text: `${summary.series} series`, color: theme.textMuted, priority: 3 },
    { text: intervalText(summary.interval), color: theme.textMuted, priority: 2 },
    ...summary.lastPoll.pipe(
      lastPollText,
      Array.map((text) => ({ text, color: theme.textMuted, priority: 1 })),
    ),
  ]

  const shown = Array.map(fittingByPriority(segments, columns), (segment, index) => ({
    text: `${index === 0 ? "" : separator}${segment.text}`,
    color: segment.color,
  }))

  return (
    <SafeText height={1} flexShrink={0} wrapMode="none" truncate fg={theme.textMuted}>
      <Runs runs={shown} style={(segment) => ({ fg: segment.color })} />
    </SafeText>
  )
}
