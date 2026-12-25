import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { selectionEvents } from "@efftui/commands/CommandRequests.ts"
import { DebugControl } from "@efftui/debug/control.ts"
import { capturedRead, debuggeeChanges, DebuggeePause, expandRemoteNode } from "@efftui/debug/debuggee.ts"
import {
  clearedPanel,
  cursorMoved,
  detailsCopy,
  detailsMoved,
  initialPanel,
  panelActions,
  PanelEvents,
  PanelFields,
  toggledNode,
} from "@efftui/debug/panel.ts"
import { asDebugProblem, failedProblem } from "@efftui/debug/problem.ts"
import { RemoteNodeRequest, withLoaded } from "@efftui/debug/tree.ts"
import { FiberId } from "@efftui/debugger/EffectDebugger.ts"
import { createEffectLogic, setupEffect } from "@xstate/effect"

import { fibersDetails } from "./pane.ts"
import * as State from "./state.ts"

const captureFibers = createEffectLogic(
  capturedRead((authority) => authority.fibers(Option.none())).pipe(
    Effect.map(({ pause, value }) => ({ pause, nodes: State.fiberNodes(value) })),
  ),
)

const FiberToInterrupt = Schema.Struct({ id: FiberId, pause: DebuggeePause })

const interruptFiber = createEffectLogic({
  schemas: { input: FiberToInterrupt },
  effect: ({ input }) =>
    DebugControl.use((control) => control.interrupt({ ...input.pause, fiberId: input.id })).pipe(asDebugProblem),
})

export const fibersPanelMachine = setupEffect({
  schemas: {
    context: Schema.Struct(PanelFields),
    events: { ...PanelEvents, ...selectionEvents, "FIBER.INTERRUPT": Schema.Struct({}) },
  },
  actions: panelActions((_context, selected) => State.locateFiber(selected)),
  actors: { debuggeeChanges, capture: captureFibers, interrupt: interruptFiber, expand: expandRemoteNode },
  states: {
    idle: {},
    capturing: {},
    captured: {},
    expanding: { schemas: { input: RemoteNodeRequest } },
    interrupting: { schemas: { input: FiberToInterrupt } },
    unavailable: {},
  },
}).createMachine({
  id: "fibersPanel",
  context: initialPanel,
  invoke: { src: "debuggeeChanges" },
  on: {
    "DEBUGGEE.PAUSED": ({ event }) => ({
      target: ".capturing" as const,
      context: { ...clearedPanel, pause: Option.some(event.pause) },
    }),
    "DEBUGGEE.RUNNING": { target: ".idle", context: clearedPanel },
    "DEBUGGEE.DETACHED": { target: ".idle", context: clearedPanel },
    "CURSOR.NEXT": ({ context }) => ({ context: cursorMoved(context, 1) }),
    "CURSOR.PREV": ({ context }) => ({ context: cursorMoved(context, -1) }),
    "TREE.RESIZED": ({ event }) => ({ context: { viewport: event.rows } }),
    "VIEWPORT.RESIZED": ({ event }) => ({ context: { body: event } }),
    "FACTS.CHANGED": ({ event }) => ({ context: { facts: event.facts } }),
    "DETAILS.SCROLL_DOWN": (args) => ({ context: detailsMoved({ ...args, detailsOf: fibersDetails, offset: 1 }) }),
    "DETAILS.SCROLL_UP": (args) => ({ context: detailsMoved({ ...args, detailsOf: fibersDetails, offset: -1 }) }),
    "DETAILS.COPY": (args, enq) =>
      enq(args.actions.requestDetailsCopy, { ...args, params: detailsCopy({ ...args, detailsOf: fibersDetails }) }),
    "VALUE.COPY": (args, enq) => enq(args.actions.requestCopy, args),
    "LOCATION.REVEAL": (args, enq) => enq(args.actions.requestReveal, args),
  },
  initial: "idle",
  states: {
    idle: {},
    capturing: {
      invoke: {
        src: "capture",
        onDone: ({ context, event }) => ({
          target: "captured",
          context: { ...State.recaptured(context, event.output.nodes), pause: Option.some(event.output.pause) },
        }),
        onError: ({ event }) => ({
          target: "unavailable",
          context: { problem: Option.some(failedProblem(event.error).problem) },
        }),
      },
    },
    captured: {
      on: {
        "NODE.TOGGLE": ({ context }) => toggledNode(context),
        "FIBER.INTERRUPT": ({ context }) =>
          Option.match(State.fiberAtCursor(context), {
            onNone: () => undefined,
            onSome: (input) => ({ target: "interrupting" as const, input }),
          }),
      },
    },
    expanding: {
      invoke: {
        src: "expand",
        input: ({ input }) => input,
        onDone: ({ context, event }) => ({
          target: "captured",
          context: { tree: withLoaded(context.tree, event.output.key, event.output.nodes) },
        }),
        onError: ({ event }) => ({
          target: "captured",
          context: { problem: Option.some(failedProblem(event.error).problem) },
        }),
      },
    },
    interrupting: {
      invoke: {
        src: "interrupt",
        input: ({ input }) => input,
        onDone: { target: "capturing" },
        onError: ({ event }) => ({
          target: "capturing",
          context: { problem: Option.some(failedProblem(event.error).problem) },
        }),
      },
    },
    unavailable: {},
  },
})
