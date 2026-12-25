import * as Schema from "effect/Schema"
import type { EventFromLogic } from "xstate"

import { Viewport } from "@efftui/app/scroll.ts"
import { reportSessionFailure, selectionActions, selectionEvents } from "@efftui/commands/CommandRequests.ts"
import { clockTicks, SpanStore, stampedTreeChanges } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { createEffectLogic, setupEffect } from "@xstate/effect"

import * as State from "./state.ts"

const resetStore = createEffectLogic(SpanStore.use((store) => store.reset).pipe(reportSessionFailure))

const NoPayload = Schema.Struct({})

const detailsCopy = selectionActions(State.tracerDetailsSelected)

export const tracerMachine = setupEffect({
  schemas: {
    context: State.TracerState,
    events: {
      "TREE.CHANGED": Schema.Struct({ tree: SpanTree.SpanTreeSchema, now: Schema.BigInt }),
      "CLOCK.TICKED": Schema.Struct({ now: Schema.BigInt }),
      "VIEWPORT.RESIZED": Viewport,
      "CURSOR.NEXT": NoPayload,
      "CURSOR.PREV": NoPayload,
      "CURSOR.NEWEST": NoPayload,
      "ROW.EXPAND": NoPayload,
      "ROW.COLLAPSE": NoPayload,
      "ROW.TOGGLE": NoPayload,
      "DETAILS.SCROLL_DOWN": NoPayload,
      "DETAILS.SCROLL_UP": NoPayload,
      "DETAILS.COPY": NoPayload,
      "TRACER.RESET": NoPayload,
      "PANE.SHOWN": NoPayload,
      "PANE.HIDDEN": NoPayload,
      ...selectionEvents,
    },
  },
  actions: { ...selectionActions(State.tracerSelected), requestDetailsCopy: detailsCopy.requestCopy },
  actors: { treeChanges: stampedTreeChanges(), resetStore, clockTicks },
}).createMachine({
  id: "tracer",
  context: State.initialState,
  invoke: { src: "treeChanges" },
  on: {
    "TREE.CHANGED": ({ context, event }) => ({ context: State.treeChanged(context, event.tree, event.now) }),
    "VIEWPORT.RESIZED": ({ context, event }) => ({
      context: State.bodyResized(context, { columns: event.columns, rows: event.rows }),
    }),
    "CURSOR.NEXT": ({ context }) => ({ context: State.cursorMoved(context, 1) }),
    "CURSOR.PREV": ({ context }) => ({ context: State.cursorMoved(context, -1) }),
    "CURSOR.NEWEST": ({ context }) => ({ context: State.wentToNewest(context) }),
    "ROW.EXPAND": ({ context }) => ({ context: State.rowExpanded(context) }),
    "ROW.COLLAPSE": ({ context }) => ({ context: State.rowCollapsed(context) }),
    "ROW.TOGGLE": ({ context }) => ({ context: State.rowToggled(context) }),
    "DETAILS.SCROLL_DOWN": ({ context }) => ({ context: State.detailsMoved(context, 1) }),
    "DETAILS.SCROLL_UP": ({ context }) => ({ context: State.detailsMoved(context, -1) }),
    "DETAILS.COPY": (args, enq) => enq(args.actions.requestDetailsCopy, args),
    "VALUE.COPY": (args, enq) => enq(args.actions.requestCopy, args),
    "LOCATION.REVEAL": (args, enq) => enq(args.actions.requestReveal, args),
  },
  type: "parallel",
  states: {
    store: {
      initial: "idle",
      states: {
        idle: {
          on: {
            "TRACER.RESET": ({ context }) => ({ target: "resetting", context: State.startedAfresh(context) }),
          },
        },
        resetting: {
          invoke: { src: "resetStore", onDone: { target: "idle" }, onError: { target: "idle" } },
        },
      },
    },
    pane: {
      initial: "hidden",
      states: {
        hidden: {
          on: { "PANE.SHOWN": { target: "shown" } },
        },
        shown: {
          on: { "PANE.HIDDEN": { target: "hidden" } },
          initial: "still",
          states: {
            still: {
              always: ({ context }) => (State.isTicking(context) ? { target: "ticking" } : undefined),
            },
            ticking: {
              invoke: { src: "clockTicks" },
              on: {
                "CLOCK.TICKED": ({ event }) => ({ context: { now: event.now } }),
              },
              always: ({ context }) => (State.isTicking(context) ? undefined : { target: "still" }),
            },
          },
        },
      },
    },
  },
})

export type TracerEvent = EventFromLogic<typeof tracerMachine>
