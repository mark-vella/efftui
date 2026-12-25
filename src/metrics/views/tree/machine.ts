import * as Schema from "effect/Schema"

import { CommandRequest } from "@efftui/commands/CommandRequests.ts"
import { MetricsFacts, noFacts } from "@efftui/metrics/facts.ts"
import { setupEffect } from "@xstate/effect"

import * as State from "./state.ts"

const TreeContext = Schema.Struct({ facts: MetricsFacts, ...State.TreeState.fields })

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
  context: { facts: noFacts, ...State.initialState },
  on: {
    "FACTS.CHANGED": ({ context, event }) => ({
      context: { facts: event.facts, ...State.factsChanged(context, { before: context.facts, after: event.facts }) },
    }),
    "DETAILS.SCROLL_DOWN": ({ context }) => ({ context: State.detailsMoved(context, context.facts, 1) }),
    "DETAILS.SCROLL_UP": ({ context }) => ({ context: State.detailsMoved(context, context.facts, -1) }),
    "VALUE.COPY": ({ context, event }, enq) =>
      enq.emit(ready(event.seq, CommandRequest.cases.Copy.make({ selected: State.rowSelected(context.facts) }))),
    "DETAILS.COPY": ({ context, event }, enq) =>
      enq.emit(
        ready(event.seq, CommandRequest.cases.Copy.make({ selected: State.detailSelected(context, context.facts) })),
      ),
    "LOCATION.REVEAL": ({ context, event }, enq) =>
      enq.emit(ready(event.seq, CommandRequest.cases.Reveal.make({ selected: State.rowSelected(context.facts) }))),
  },
})
