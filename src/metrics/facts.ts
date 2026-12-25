import * as Array from "effect/Array"
import type * as DateTime from "effect/DateTime"
import type * as Duration from "effect/Duration"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { Viewport } from "@efftui/app/scroll.ts"
import { ClientInfo } from "@efftui/devtools/domain.ts"
import { chartsSplit, split } from "@efftui/ui/layout-budget.ts"

import { MetricHistory, noHistory } from "./history.ts"
import { MetricView } from "./metric-view.ts"
import { DefaultPollInterval } from "./poller.ts"
import { PollingStatus } from "./polling.ts"
import { freshness } from "./provenance.ts"
import type { Freshness } from "./provenance.ts"
import * as MetricsTree from "./tree.ts"

export type MetricsView = typeof MetricsView.Type

export const MetricsView = Schema.Literals(["tree", "charts"])

export type MetricsFacts = typeof MetricsFacts.Type

export const MetricsFacts = Schema.Struct({
  views: Schema.Array(MetricView),
  history: MetricHistory,
  status: PollingStatus,
  interval: Schema.Duration,
  lastPoll: Schema.DateTimeUtc.pipe(Schema.Option),
  now: Schema.DateTimeUtc.pipe(Schema.Option),
  clients: Schema.Array(ClientInfo),
  expansion: MetricsTree.Expansion,
  cursor: MetricsTree.RowId.pipe(Schema.Option),
  body: Viewport,
})

export const noFacts: MetricsFacts = {
  views: [],
  history: noHistory,
  status: PollingStatus.cases.Idle.make({}),
  interval: DefaultPollInterval,
  lastPoll: Option.none(),
  now: Option.none(),
  clients: [],
  expansion: {},
  cursor: Option.none(),
  body: { columns: 0, rows: 0 },
}

export const noSourceLocation = "Metrics have no source location"

export const rowsOf = (facts: MetricsFacts) => MetricsTree.treeRows(facts.views, facts.expansion)

export const rowAtCursor = (facts: MetricsFacts) => {
  const rows = rowsOf(facts)

  return Array.get(rows, MetricsTree.cursorIndex(rows, facts.cursor))
}

const keyOf = MetricsTree.TreeRow.$match({
  Metric: (metric) => metric.view.key,
  Detail: (detail) => detail.key,
})

export const selectedKey = Function.flow(rowAtCursor, Option.map(keyOf))

export const selectedIndex = (facts: MetricsFacts) =>
  selectedKey(facts).pipe(
    Option.flatMap((key) => Array.findFirstIndex(facts.views, (view) => view.key === key)),
    Option.getOrElse(() => 0),
  )

export const selectedView = (facts: MetricsFacts) =>
  Option.flatMap(selectedKey(facts), (key) => Array.findFirst(facts.views, (view) => view.key === key))

export const treeSplit = (facts: MetricsFacts) => split(facts.body, "row")

export const chartsSplitOf = (facts: MetricsFacts) => chartsSplit(facts.body)

export const polledClient = (facts: MetricsFacts): Option.Option<ClientInfo> =>
  PollingStatus.match(facts.status, {
    Idle: () => Option.none(),
    Polling: (polling) => Array.findFirst(facts.clients, (client) => client.id === polling.clientId),
    Stalled: (stalled) => Array.findFirst(facts.clients, (client) => client.id === stalled.clientId),
    Paused: (paused) => Array.findFirst(facts.clients, (client) => client.id === paused.clientId),
  })

export const freshnessOf = (facts: MetricsFacts) =>
  freshness(facts.status, { lastPoll: facts.lastPoll, now: facts.now })

export type PollingSummary = {
  readonly freshness: Freshness
  readonly status: PollingStatus
  readonly client: Option.Option<string>
  readonly series: number
  readonly interval: Duration.Duration
  readonly lastPoll: Option.Option<DateTime.Utc>
}

export const pollingSummary = (facts: MetricsFacts): PollingSummary => ({
  freshness: freshnessOf(facts),
  status: facts.status,
  client: Option.map(polledClient(facts), (client) => client.name),
  series: facts.views.length,
  interval: facts.interval,
  lastPoll: facts.lastPoll,
})
