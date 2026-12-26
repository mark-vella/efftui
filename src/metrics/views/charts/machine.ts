import * as Equal from "effect/Equal"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { scrollTopFor } from "@efftui/app/scroll.ts"
import { CommandRequest } from "@efftui/commands/CommandRequests.ts"
import type { Selected } from "@efftui/commands/selection.ts"
import {
  chartsSplitOf,
  MetricsFacts,
  noFacts,
  noSourceLocation,
  selectedIndex,
  selectedKey,
  selectedView,
} from "@efftui/metrics/facts.ts"
import { chartListRows } from "@efftui/ui/layout-budget.ts"
import { setupEffect } from "@xstate/effect"

import { clampedOffset } from "./MetricChart.ts"
import { chartDetailsWindow } from "./pane.ts"

const ChartsContext = Schema.Struct({ facts: MetricsFacts, chartsScroll: Schema.Int, details: Schema.Int })

type ChartsContext = typeof ChartsContext.Type

const factsChanged = (context: ChartsContext, facts: MetricsFacts): ChartsContext => ({
  facts,
  chartsScroll: scrollTopFor(
    context.chartsScroll,
    selectedIndex(facts),
    facts.views.length,
    chartListRows(chartsSplitOf(facts)),
  ),
  details: Equal.equals(selectedKey(context.facts), selectedKey(facts)) ? context.details : 0,
})

const scrolledDetails = ({ facts, details }: ChartsContext, by: number) =>
  Option.match(chartDetailsWindow(facts), {
    onNone: () => 0,
    onSome: ({ anchor, size, total }) => clampedOffset(anchor, details + by, size, total),
  })

const chartsSelected = ({ facts }: ChartsContext): Option.Option<Selected> =>
  Option.map(selectedView(facts), (view) => ({
    copy: Option.some({ name: view.id, text: view.headline }),
    location: Result.fail(noSourceLocation),
  }))

const ready = (seq: number, request: CommandRequest) => ({ type: "REQUEST.READY" as const, seq, request })

const Seq = Schema.Struct({ seq: Schema.Int })

const NoPayload = Schema.Struct({})

export const metricsChartsMachine = setupEffect({
  schemas: {
    context: ChartsContext,
    events: {
      "FACTS.CHANGED": Schema.Struct({ facts: MetricsFacts }),
      "DETAILS.SCROLL_DOWN": NoPayload,
      "DETAILS.SCROLL_UP": NoPayload,
      "VALUE.COPY": Seq,
      "DETAILS.COPY": Seq,
      "LOCATION.REVEAL": Seq,
    },
    emitted: { "REQUEST.READY": Schema.Struct({ seq: Schema.Int, request: CommandRequest }) },
  },
}).createMachine({
  id: "metricsCharts",
  context: { facts: noFacts, chartsScroll: 0, details: 0 },
  on: {
    "FACTS.CHANGED": ({ context, event }) => ({ context: factsChanged(context, event.facts) }),
    "DETAILS.SCROLL_DOWN": ({ context }) => ({ context: { details: scrolledDetails(context, 1) } }),
    "DETAILS.SCROLL_UP": ({ context }) => ({ context: { details: scrolledDetails(context, -1) } }),
    "VALUE.COPY": ({ context, event }, enq) =>
      enq.emit(ready(event.seq, CommandRequest.cases.Copy.make({ selected: chartsSelected(context) }))),
    "DETAILS.COPY": ({ context, event }, enq) =>
      enq.emit(ready(event.seq, CommandRequest.cases.Copy.make({ selected: chartsSelected(context) }))),
    "LOCATION.REVEAL": ({ context, event }, enq) =>
      enq.emit(ready(event.seq, CommandRequest.cases.Reveal.make({ selected: chartsSelected(context) }))),
  },
})
