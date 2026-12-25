import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"

import { useCommandKeys } from "@efftui/keymap/hooks.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import type { Theme } from "@efftui/theme/palette.ts"
import { Runs } from "@efftui/ui/Runs.tsx"
import { SafeText } from "@efftui/ui/SafeText.tsx"
import { useTheme } from "@efftui/ui/use-theme.ts"

import type { PollingSummary } from "./facts.ts"
import * as Provenance from "./provenance.ts"
import { fittingByPriority } from "./text.ts"

type Segment = {
  readonly text: string
  readonly color: string
  readonly priority: number
}

const pausedText = (maybeResumeKeys: Option.Option<string>) =>
  Option.match(maybeResumeKeys, {
    onNone: () => "Paused",
    onSome: (keys) => `Paused - press ${keys} to resume`,
  })

const stateSegment = (
  theme: Theme,
  maybeResumeKeys: Option.Option<string>,
): ((freshness: Provenance.Freshness) => Segment) =>
  Provenance.Freshness.$match({
    Idle: () => ({ text: "Idle - no active client", color: theme.textMuted, priority: 0 }),
    Paused: () => ({ text: pausedText(maybeResumeKeys), color: theme.warning, priority: 0 }),
    Waiting: () => ({ text: "Polling - waiting for the first reply", color: theme.info, priority: 0 }),
    Live: () => ({ text: "Polling", color: theme.success, priority: 0 }),
    Stalled: (stalled) => ({
      text: `Stalled - ${Provenance.stalledText(stalled.sinceLastReply)}`,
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
  const maybeResumeKeys = useCommandKeys(CommandMap.metrics_resume)

  const segments: ReadonlyArray<Segment> = [
    Function.pipe(summary.freshness, stateSegment(theme, maybeResumeKeys)),
    ...summary.client.pipe(
      Option.map((name) => ({ text: name, color: theme.text, priority: 4 })),
      Option.toArray,
    ),
    { text: `${summary.series} series`, color: theme.textMuted, priority: 3 },
    { text: Provenance.intervalText(summary.interval), color: theme.textMuted, priority: 2 },
    ...summary.lastPoll.pipe(
      Provenance.lastPollText,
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
