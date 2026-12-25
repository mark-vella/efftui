import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Record from "effect/Record"

import { rowAtCursor, rowsOf, selectedIndex } from "./facts.ts"
import type { MetricsFacts } from "./facts.ts"
import { frameHistory, framePolledAt, frameViews } from "./frame.ts"
import { PollIntervalMillis } from "./poller.ts"
import type { PolledMetrics } from "./polling.ts"
import { moveCursor, TreeRow } from "./tree.ts"

const IntervalPresets = Array.map(PollIntervalMillis.literals, Duration.millis)

export const slowerPreset = (interval: Duration.Duration) =>
  Array.findFirst(IntervalPresets, (preset) => Duration.isGreaterThan(preset, interval))

export const fasterPreset = (interval: Duration.Duration) =>
  Array.findLast(IntervalPresets, (preset) => Duration.isLessThan(preset, interval))

type Change = Partial<MetricsFacts>

const unchanged: Change = {}

export const polledChanged = (polled: PolledMetrics): Change => ({
  status: polled.status,
  views: frameViews(polled.frame),
  history: frameHistory(polled.frame),
  lastPoll: framePolledAt(polled.frame),
})

export const cursorMoved: {
  (by: number): (facts: MetricsFacts) => Change
  (facts: MetricsFacts, by: number): Change
} = Function.dual(2, (facts: MetricsFacts, by: number): Change => ({
  cursor: moveCursor(rowsOf(facts), facts.cursor, by),
}))

export const chartMoved: {
  (by: number): (facts: MetricsFacts) => Change
  (facts: MetricsFacts, by: number): Change
} = Function.dual(2, (facts: MetricsFacts, by: number): Change => {
  const index = Number.clamp(selectedIndex(facts) + by, {
    minimum: 0,
    maximum: Number.max(facts.views.length - 1, 0),
  })

  return Option.match(Array.get(facts.views, index), {
    onNone: () => unchanged,
    onSome: (view) => ({ cursor: Option.some({ key: view.key, detail: Option.none() }) }),
  })
})

const folded = (facts: MetricsFacts, change: { readonly key: string; readonly expanded: boolean }): Change => ({
  expansion: Record.set(facts.expansion, change.key, change.expanded),
  cursor: Option.some({ key: change.key, detail: Option.none() }),
})

export const metricExpanded = (facts: MetricsFacts): Change =>
  rowAtCursor(facts).pipe(
    Option.flatMap(
      TreeRow.$match({
        Metric: (metric) => (metric.expandable ? Option.some(metric.view.key) : Option.none()),
        Detail: () => Option.none(),
      }),
    ),
    Option.match({ onNone: () => unchanged, onSome: (key) => folded(facts, { key, expanded: true }) }),
  )

export const metricCollapsed = (facts: MetricsFacts): Change =>
  rowAtCursor(facts).pipe(
    Option.flatMap(
      TreeRow.$match({
        Metric: (metric) => (metric.expanded ? Option.some(metric.view.key) : Option.none()),
        Detail: (detail) => Option.some(detail.key),
      }),
    ),
    Option.match({ onNone: () => unchanged, onSome: (key) => folded(facts, { key, expanded: false }) }),
  )
