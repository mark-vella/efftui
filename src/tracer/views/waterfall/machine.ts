import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { EventFromLogic } from "xstate"

import { Viewport } from "@efftui/app/scroll.ts"
import { selectionActions, selectionEvents } from "@efftui/commands/CommandRequests.ts"
import { clockTicks, stampedTreeChanges } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { setupEffect } from "@xstate/effect"

import * as TimelineLayout from "./TimelineLayout.ts"
import * as State from "./state.ts"

const TimelineContext = Schema.Struct({ ...State.TimelineState.fields, treeSpan: Schema.Option(Schema.String) })

export type TimelineContext = typeof TimelineContext.Type

const NoPayload = Schema.Struct({})

export const timelineMachine = setupEffect({
  schemas: {
    context: TimelineContext,
    events: {
      "TREE.CHANGED": Schema.Struct({ tree: SpanTree.SpanTreeSchema, now: Schema.BigInt }),
      "CLOCK.TICKED": Schema.Struct({ now: Schema.BigInt }),
      "VIEWPORT.RESIZED": Viewport,
      "CURSOR.NEXT": NoPayload,
      "CURSOR.PREV": NoPayload,
      "CURSOR.NEWEST": NoPayload,
      "ROW.EXPAND": NoPayload,
      "ROW.COLLAPSE": NoPayload,
      "WINDOW.ZOOM_IN": NoPayload,
      "WINDOW.ZOOM_OUT": NoPayload,
      "WINDOW.PAN_EARLIER": NoPayload,
      "WINDOW.PAN_LATER": NoPayload,
      "WINDOW.FIT": NoPayload,
      "FOLLOW.TOGGLE": NoPayload,
      "SCOPE.TOGGLE": NoPayload,
      "TREE.SPAN_SELECTED": Schema.Struct({ spanId: Schema.Option(Schema.String) }),
      "DETAILS.SCROLL_DOWN": NoPayload,
      "DETAILS.SCROLL_UP": NoPayload,
      "DETAILS.COPY": NoPayload,
      "PANE.SHOWN": NoPayload,
      "PANE.HIDDEN": NoPayload,
      ...selectionEvents,
    },
  },
  actions: {
    ...selectionActions(State.timelineSelected),
    requestDetailsCopy: selectionActions(State.timelineDetailsSelected).requestCopy,
  },
  actors: { treeChanges: stampedTreeChanges(TimelineLayout.layOutAhead), clockTicks },
}).createMachine({
  id: "timeline",
  context: { ...State.initialState, treeSpan: Option.none() },
  invoke: { src: "treeChanges" },
  on: {
    "VIEWPORT.RESIZED": ({ context, event }) => ({ context: State.bodyResized(context, event) }),
    "TREE.SPAN_SELECTED": ({ event }) => ({ context: { treeSpan: event.spanId } }),
    "CURSOR.NEXT": ({ context }) => ({ context: State.cursorMoved(context, 1) }),
    "CURSOR.PREV": ({ context }) => ({ context: State.cursorMoved(context, -1) }),
    "CURSOR.NEWEST": ({ context }) => ({ context: State.wentToNewest(context) }),
    "ROW.EXPAND": ({ context }) => ({ context: State.rowExpanded(context) }),
    "ROW.COLLAPSE": ({ context }) => ({ context: State.rowCollapsed(context) }),
    "WINDOW.ZOOM_IN": ({ context }) => ({ context: State.zoomedIn(context) }),
    "WINDOW.ZOOM_OUT": ({ context }) => ({ context: State.zoomedOut(context) }),
    "WINDOW.PAN_EARLIER": ({ context }) => ({ context: State.pannedEarlier(context) }),
    "WINDOW.PAN_LATER": ({ context }) => ({ context: State.pannedLater(context) }),
    "WINDOW.FIT": ({ context }) => ({ context: State.windowFitted(context) }),
    "FOLLOW.TOGGLE": ({ context }) => ({ context: State.followToggled(context) }),
    "SCOPE.TOGGLE": ({ context }) => ({ context: State.scopeToggled(context) }),
    "DETAILS.SCROLL_DOWN": ({ context }) => ({ context: State.detailsMoved(context, 1) }),
    "DETAILS.SCROLL_UP": ({ context }) => ({ context: State.detailsMoved(context, -1) }),
    "DETAILS.COPY": (args, enq) => enq(args.actions.requestDetailsCopy, args),
    "VALUE.COPY": (args, enq) => enq(args.actions.requestCopy, args),
    "LOCATION.REVEAL": (args, enq) => enq(args.actions.requestReveal, args),
  },
  initial: "hidden",
  states: {
    hidden: {
      on: {
        "TREE.CHANGED": ({ context, event }) => ({
          context: State.treeChangedWhileHidden(context, event.tree, event.now),
        }),
        "PANE.SHOWN": ({ context }) => ({
          target: "shown",
          context: State.shown(context, context.treeSpan),
        }),
      },
    },
    shown: {
      on: {
        "TREE.CHANGED": ({ context, event }) => ({
          context: State.treeChanged(context, { tree: event.tree, now: event.now, treeSpan: context.treeSpan }),
        }),
        "PANE.HIDDEN": { target: "hidden" },
      },
      initial: "still",
      states: {
        still: {
          always: ({ context }) => (State.isLive(context) ? { target: "ticking" } : undefined),
        },
        ticking: {
          invoke: { src: "clockTicks" },
          on: {
            "CLOCK.TICKED": ({ context, event }) => ({ context: State.clockTicked(context, event.now) }),
          },
          always: ({ context }) => (State.isLive(context) ? undefined : { target: "still" }),
        },
      },
    },
  },
})

export type TimelineEvent = EventFromLogic<typeof timelineMachine>
