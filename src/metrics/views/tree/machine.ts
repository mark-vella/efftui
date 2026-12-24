import * as Equal from "effect/Equal"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { scrollTopFor } from "@efftui/app/scroll.ts"
import { CommandRequest } from "@efftui/commands/CommandRequests.ts"
import type { Selected } from "@efftui/commands/selection.ts"
import {
  MetricsFacts,
  noFacts,
  noSourceLocation,
  rowAtCursor,
  rowsOf,
  selectedKey,
  treeSplit,
} from "@efftui/metrics/facts.ts"
import { cursorIndex, TreeRow } from "@efftui/metrics/tree.ts"
import * as Details from "@efftui/ui/details.ts"
import { metricRows } from "@efftui/ui/layout-budget.ts"
import { setupEffect } from "@xstate/effect"

import { treeDetails, treeDetailsRows } from "./pane.ts"

const TreeContext = Schema.Struct({ facts: MetricsFacts, treeScroll: Schema.Int, details: Details.LineCursor })

type TreeContext = typeof TreeContext.Type

const factsChanged = (context: TreeContext, facts: MetricsFacts): TreeContext => {
  const rows = rowsOf(facts)

  return {
    facts,
    treeScroll: scrollTopFor(
      context.treeScroll,
      cursorIndex(rows, facts.cursor),
      rows.length,
      metricRows(treeSplit(facts)),
    ),
    details: Equal.equals(selectedKey(context.facts), selectedKey(facts)) ? context.details : Details.cursorAtTop,
  }
}

const movedDetails = ({ facts, details }: TreeContext, by: number) =>
  Details.movedCursor(details, treeDetails(facts).full, treeDetailsRows(facts), by)

const copyOfRow = TreeRow.$match({
  Metric: ({ view }) => ({ name: view.id, text: view.headline }),
  Detail: ({ metricId, detail }) => ({ name: `${detail.label} of ${metricId}`, text: detail.value }),
})

const treeSelected = ({ facts }: TreeContext): Option.Option<Selected> =>
  Option.map(rowAtCursor(facts), (row) => ({
    copy: Option.some(copyOfRow(row)),
    location: Result.fail(noSourceLocation),
  }))

const treeDetailsSelected = ({ facts, details }: TreeContext): Option.Option<Selected> =>
  Option.map(rowAtCursor(facts), () => ({
    copy: Details.copyAtCursor(details, treeDetails(facts).full),
    location: Result.fail(noSourceLocation),
  }))

const ready = (seq: number, request: CommandRequest) => ({ type: "REQUEST.READY" as const, seq, request })

const Seq = Schema.Struct({ seq: Schema.Int })

const NoPayload = Schema.Struct({})

export const metricsTreeMachine = setupEffect({
  schemas: {
    context: TreeContext,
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
  id: "metricsTree",
  context: { facts: noFacts, treeScroll: 0, details: Details.cursorAtTop },
  on: {
    "FACTS.CHANGED": ({ context, event }) => ({ context: factsChanged(context, event.facts) }),
    "DETAILS.SCROLL_DOWN": ({ context }) => ({ context: { details: movedDetails(context, 1) } }),
    "DETAILS.SCROLL_UP": ({ context }) => ({ context: { details: movedDetails(context, -1) } }),
    "VALUE.COPY": ({ context, event }, enq) =>
      enq.emit(ready(event.seq, CommandRequest.cases.Copy.make({ selected: treeSelected(context) }))),
    "DETAILS.COPY": ({ context, event }, enq) =>
      enq.emit(ready(event.seq, CommandRequest.cases.Copy.make({ selected: treeDetailsSelected(context) }))),
    "LOCATION.REVEAL": ({ context, event }, enq) =>
      enq.emit(ready(event.seq, CommandRequest.cases.Reveal.make({ selected: treeSelected(context) }))),
  },
})
