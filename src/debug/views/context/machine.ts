import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { selectionEvents } from "@efftui/commands/CommandRequests.ts"
import { capturedRead, debuggeeChanges, expandRemoteNode } from "@efftui/debug/debuggee.ts"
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
  withTree,
} from "@efftui/debug/panel.ts"
import type { PanelContext } from "@efftui/debug/panel.ts"
import { failedProblem } from "@efftui/debug/problem.ts"
import { RemoteNodeRequest, treeOf, variableNodes, withLoaded } from "@efftui/debug/tree.ts"
import { createEffectLogic, setupEffect } from "@xstate/effect"

import { contextDetails, noSourceLocation } from "./pane.ts"

const captureContext = createEffectLogic(
  capturedRead((authority) => authority.context(Option.none())).pipe(
    Effect.map(({ pause, value }) => ({ pause, nodes: variableNodes(value, "context") })),
  ),
)

const contextActions = panelActions<PanelContext>(() => Result.fail(noSourceLocation))

export const contextPanelMachine = setupEffect({
  schemas: {
    context: Schema.Struct(PanelFields),
    events: { ...PanelEvents, ...selectionEvents },
  },
  actions: contextActions,
  actors: { debuggeeChanges, capture: captureContext, expand: expandRemoteNode },
  states: {
    idle: {},
    capturing: {},
    captured: {},
    expanding: { schemas: { input: RemoteNodeRequest } },
    unavailable: {},
  },
}).createMachine({
  id: "contextPanel",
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
    "DETAILS.SCROLL_DOWN": (args) => ({ context: detailsMoved({ ...args, detailsOf: contextDetails, offset: 1 }) }),
    "DETAILS.SCROLL_UP": (args) => ({ context: detailsMoved({ ...args, detailsOf: contextDetails, offset: -1 }) }),
    "DETAILS.COPY": (args, enq) =>
      enq(args.actions.requestDetailsCopy, { ...args, params: detailsCopy({ ...args, detailsOf: contextDetails }) }),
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
          context: { ...withTree(context, treeOf(event.output.nodes)), pause: Option.some(event.output.pause) },
        }),
        onError: ({ event }) => ({
          target: "unavailable",
          context: { problem: Option.some(failedProblem(event.error).problem) },
        }),
      },
    },
    captured: {
      on: { "NODE.TOGGLE": ({ context }) => toggledNode(context) },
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
    unavailable: {},
  },
})
