import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import type { EventFromLogic } from "xstate"

import { Viewport } from "@efftui/app/scroll.ts"
import { selectionActions, selectionEvents } from "@efftui/commands/CommandRequests.ts"
import { clockTicks, stampedTreeChanges } from "@efftui/tracer/SpanStore.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { setupEffect } from "@xstate/effect"

import * as State from "./state.ts"

const FlameContext = Schema.Struct({ ...State.FlameState.fields, waterfallTrace: Schema.Option(Schema.String) })

export type FlameContext = typeof FlameContext.Type

const NoPayload = Schema.Struct({})

export const flameMachine = setupEffect({
  schemas: {
    context: FlameContext,
    events: {
      "TREE.CHANGED": Schema.Struct({ tree: SpanTree.SpanTreeSchema, now: Schema.BigInt }),
      "CLOCK.TICKED": Schema.Struct({ now: Schema.BigInt }),
      "VIEWPORT.RESIZED": Viewport,
      "WATERFALL.TRACE_SELECTED": Schema.Struct({ rootId: Schema.Option(Schema.String) }),
      "BOX.CHILD": NoPayload,
      "BOX.PARENT": NoPayload,
      "BOX.PREVIOUS": NoPayload,
      "BOX.NEXT": NoPayload,
      "ZOOM.IN": NoPayload,
      "ZOOM.RESET": NoPayload,
      "SCOPE.TOGGLE": NoPayload,
      "DETAILS.SCROLL_DOWN": NoPayload,
      "DETAILS.SCROLL_UP": NoPayload,
      "PANE.SHOWN": NoPayload,
      "PANE.HIDDEN": NoPayload,
      ...selectionEvents,
    },
  },
  actions: selectionActions(State.flameSelected),
  actors: { treeChanges: stampedTreeChanges(), clockTicks },
}).createMachine({
  id: "flame",
  context: { ...State.initialState, waterfallTrace: Option.none() },
  invoke: { src: "treeChanges" },
  on: {
    "VIEWPORT.RESIZED": ({ context, event }) => ({ context: State.bodyResized(context, event) }),
    "WATERFALL.TRACE_SELECTED": ({ event }) => ({ context: { waterfallTrace: event.rootId } }),
    "BOX.CHILD": ({ context }) => ({ context: State.movedToChild(context) }),
    "BOX.PARENT": ({ context }) => ({ context: State.movedToParent(context) }),
    "BOX.PREVIOUS": ({ context }) => ({ context: State.movedToPrevious(context) }),
    "BOX.NEXT": ({ context }) => ({ context: State.movedToNext(context) }),
    "ZOOM.IN": ({ context }) => ({ context: State.zoomedIn(context) }),
    "ZOOM.RESET": ({ context }) => ({ context: State.zoomReset(context) }),
    "SCOPE.TOGGLE": ({ context }) => ({ context: State.scopeToggled(context, context.waterfallTrace) }),
    "DETAILS.SCROLL_DOWN": ({ context }) => ({ context: State.detailsScrolled(context, 1) }),
    "DETAILS.SCROLL_UP": ({ context }) => ({ context: State.detailsScrolled(context, -1) }),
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
        "PANE.SHOWN": ({ context }) => ({ target: "shown", context: State.shown(context) }),
      },
    },
    shown: {
      on: {
        "TREE.CHANGED": ({ context, event }) => ({ context: State.treeChanged(context, event.tree, event.now) }),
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

export type FlameEvent = EventFromLogic<typeof flameMachine>
