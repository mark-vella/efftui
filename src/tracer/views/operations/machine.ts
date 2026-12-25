import * as Schema from "effect/Schema"
import type { EventFromLogic } from "xstate"

import { Viewport } from "@efftui/app/scroll.ts"
import { selectionActions, selectionEvents } from "@efftui/commands/CommandRequests.ts"
import * as OperationStats from "@efftui/tracer/OperationStats.ts"
import { treeChanges } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { setupEffect } from "@xstate/effect"

import * as State from "./state.ts"

const NoPayload = Schema.Struct({})

export const operationsMachine = setupEffect({
  schemas: {
    context: State.OperationsState,
    events: {
      "TREE.CHANGED": Schema.Struct({ tree: SpanTree.SpanTreeSchema }),
      "VIEWPORT.RESIZED": Viewport,
      "CURSOR.NEXT": NoPayload,
      "CURSOR.PREV": NoPayload,
      "CURSOR.TOP": NoPayload,
      "SORT.NEXT": NoPayload,
      "SORT.REVERSE": NoPayload,
      "DETAILS.SCROLL_DOWN": NoPayload,
      "DETAILS.SCROLL_UP": NoPayload,
      "PANE.SHOWN": NoPayload,
      "PANE.HIDDEN": NoPayload,
      ...selectionEvents,
    },
  },
  actions: selectionActions(State.operationsSelected),
  actors: { treeChanges: treeChanges(OperationStats.warmSubtreeStats) },
}).createMachine({
  id: "operations",
  context: State.initialState,
  invoke: { src: "treeChanges" },
  on: {
    "VIEWPORT.RESIZED": ({ context, event }) => ({
      context: State.bodyResized(context, { columns: event.columns, rows: event.rows }),
    }),
    "CURSOR.NEXT": ({ context }) => ({ context: State.cursorMoved(context, 1) }),
    "CURSOR.PREV": ({ context }) => ({ context: State.cursorMoved(context, -1) }),
    "CURSOR.TOP": ({ context }) => ({ context: State.wentToTop(context) }),
    "DETAILS.SCROLL_DOWN": ({ context }) => ({ context: State.detailsScrolled(context, 1) }),
    "DETAILS.SCROLL_UP": ({ context }) => ({ context: State.detailsScrolled(context, -1) }),
    "SORT.NEXT": ({ context }) => ({ context: State.sortedByNext(context) }),
    "SORT.REVERSE": ({ context }) => ({ context: State.sortReversed(context) }),
    "VALUE.COPY": (args, enq) => enq(args.actions.requestCopy, args),
    "LOCATION.REVEAL": (args, enq) => enq(args.actions.requestReveal, args),
  },
  initial: "hidden",
  states: {
    hidden: {
      on: {
        "TREE.CHANGED": ({ context, event }) => ({ context: State.treeChangedWhileHidden(context, event.tree) }),
        "PANE.SHOWN": ({ context }) => ({ target: "shown", context: State.shown(context) }),
      },
    },
    shown: {
      on: {
        "TREE.CHANGED": ({ context, event }) => ({ context: State.treeChanged(context, event.tree) }),
        "PANE.HIDDEN": { target: "hidden" },
      },
    },
  },
})

export type OperationsEvent = EventFromLogic<typeof operationsMachine>
