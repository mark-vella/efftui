import * as Schema from "effect/Schema"
import type { EventFromLogic } from "xstate"

import { Viewport } from "@efftui/app/scroll.ts"
import { selectionActions, selectionEvents } from "@efftui/commands/CommandRequests.ts"
import { treeChanges } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { setupEffect } from "@xstate/effect"

import * as State from "./state.ts"

const NoPayload = Schema.Struct({})

export const heatmapMachine = setupEffect({
  schemas: {
    context: State.HeatmapState,
    events: {
      "TREE.CHANGED": Schema.Struct({ tree: SpanTree.SpanTreeSchema }),
      "VIEWPORT.RESIZED": Viewport,
      "CURSOR.LEFT": NoPayload,
      "CURSOR.RIGHT": NoPayload,
      "CURSOR.UP": NoPayload,
      "CURSOR.DOWN": NoPayload,
      "CURSOR.BUSIEST": NoPayload,
      "FILTER.NEXT": NoPayload,
      "FILTER.PREVIOUS": NoPayload,
      "DETAILS.SCROLL_DOWN": NoPayload,
      "DETAILS.SCROLL_UP": NoPayload,
      "PANE.SHOWN": NoPayload,
      "PANE.HIDDEN": NoPayload,
      ...selectionEvents,
    },
  },
  actions: selectionActions(State.heatmapSelected),
  actors: { treeChanges: treeChanges() },
}).createMachine({
  id: "heatmap",
  context: State.initialState,
  on: {
    "VIEWPORT.RESIZED": ({ context, event }) => ({
      context: State.bodyResized(context, { columns: event.columns, rows: event.rows }),
    }),
    "CURSOR.LEFT": ({ context }) => ({ context: State.cursorMoved(context, { columns: -1, bands: 0 }) }),
    "CURSOR.RIGHT": ({ context }) => ({ context: State.cursorMoved(context, { columns: 1, bands: 0 }) }),
    "CURSOR.UP": ({ context }) => ({ context: State.cursorMoved(context, { columns: 0, bands: 1 }) }),
    "CURSOR.DOWN": ({ context }) => ({ context: State.cursorMoved(context, { columns: 0, bands: -1 }) }),
    "CURSOR.BUSIEST": ({ context }) => ({ context: State.wentToBusiest(context) }),
    "FILTER.NEXT": ({ context }) => ({ context: State.filteredByNext(context) }),
    "FILTER.PREVIOUS": ({ context }) => ({ context: State.filteredByPrevious(context) }),
    "DETAILS.SCROLL_DOWN": ({ context }) => ({ context: State.detailsScrolled(context, 1) }),
    "DETAILS.SCROLL_UP": ({ context }) => ({ context: State.detailsScrolled(context, -1) }),
    "VALUE.COPY": (args, enq) => enq(args.actions.requestCopy, args),
    "LOCATION.REVEAL": (args, enq) => enq(args.actions.requestReveal, args),
  },
  initial: "hidden",
  states: {
    hidden: {
      on: {
        "PANE.SHOWN": { target: "shown" },
      },
    },
    shown: {
      invoke: { src: "treeChanges" },
      on: {
        "TREE.CHANGED": ({ context, event }) => ({ context: State.treeChanged(context, event.tree) }),
        "PANE.HIDDEN": { target: "hidden" },
      },
    },
  },
})

export type HeatmapEvent = EventFromLogic<typeof heatmapMachine>
