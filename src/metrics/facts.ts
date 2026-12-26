import * as Array from "effect/Array"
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
import { cursorIndex, Expansion, RowId, TreeRow, treeRows } from "./tree.ts"

export const MetricsView = Schema.Literals(["tree", "charts"])

export type MetricsView = typeof MetricsView.Type

export const MetricsFacts = Schema.Struct({
  views: Schema.Array(MetricView),
  history: MetricHistory,
  status: PollingStatus,
  interval: Schema.Duration,
  lastPoll: Schema.Option(Schema.DateTimeUtc),
  now: Schema.Option(Schema.DateTimeUtc),
  clients: Schema.Array(ClientInfo),
  expansion: Expansion,
  cursor: Schema.Option(RowId),
  shown: MetricsView,
  body: Viewport,
})

export type MetricsFacts = typeof MetricsFacts.Type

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
  shown: "tree",
  body: { columns: 0, rows: 0 },
}

export const noSourceLocation = "Metrics have no source location"

export const rowsOf = (facts: MetricsFacts) => treeRows(facts.views, facts.expansion)

export const rowAtCursor = (facts: MetricsFacts) => {
  const rows = rowsOf(facts)

  return Array.get(rows, cursorIndex(rows, facts.cursor))
}

const keyOf = TreeRow.$match({
  Metric: ({ view }) => view.key,
  Detail: ({ key }) => key,
})

export const selectedKey = (facts: MetricsFacts): Option.Option<string> => Option.map(rowAtCursor(facts), keyOf)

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
    Polling: ({ clientId }) => Array.findFirst(facts.clients, (client) => client.id === clientId),
    Stalled: ({ clientId }) => Array.findFirst(facts.clients, (client) => client.id === clientId),
    Paused: ({ clientId }) => Array.findFirst(facts.clients, (client) => client.id === clientId),
  })

export const freshnessOf = (facts: MetricsFacts) => freshness(facts.status, facts.lastPoll, facts.now)

export type PollingSummary = {
  readonly freshness: ReturnType<typeof freshness>
  readonly status: PollingStatus
  readonly client: Option.Option<string>
  readonly series: number
  readonly interval: MetricsFacts["interval"]
  readonly lastPoll: MetricsFacts["lastPoll"]
}

export const pollingSummary = (facts: MetricsFacts): PollingSummary => ({
  freshness: freshnessOf(facts),
  status: facts.status,
  client: Option.map(polledClient(facts), (client) => client.name),
  series: facts.views.length,
  interval: facts.interval,
  lastPoll: facts.lastPoll,
})
