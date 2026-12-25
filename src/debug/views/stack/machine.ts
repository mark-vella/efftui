import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { selectionEvents } from "@efftui/commands/CommandRequests.ts"
import { AppConfig } from "@efftui/config/AppConfig.ts"
import { capturedRead, debuggeeChanges, expandRemoteNode } from "@efftui/debug/debuggee.ts"
import {
  cursorMoved,
  detailsCopy,
  detailsMoved,
  initialPanel,
  panelActions,
  PanelEvents,
  toggledNode,
  withTree,
} from "@efftui/debug/panel.ts"
import { failedProblem } from "@efftui/debug/problem.ts"
import { RemoteNodeRequest, treeOf, withLoaded } from "@efftui/debug/tree.ts"
import { createEffectLogic, setupEffect } from "@xstate/effect"

import { spanStackDetails } from "./pane.ts"
import * as State from "./state.ts"

const spanStackIgnoreList = AppConfig.useSync(({ settings }) => settings.debug.spanStackIgnoreList)

const captureSpanStack = createEffectLogic(
  Effect.all(
    {
      frames: capturedRead((authority) => authority.spanStack(Option.none())),
      ignoreList: spanStackIgnoreList,
    },
    { concurrency: 1 },
  ).pipe(
    Effect.map(({ frames, ignoreList }) => ({
      pause: frames.pause,
      frames: frames.value.map(State.spanNode),
      ignoreList,
    })),
  ),
)

export const spanStackPanelMachine = setupEffect({
  schemas: {
    context: State.SpanStackContext,
    events: { ...PanelEvents, ...selectionEvents, "IGNORE_LIST.TOGGLE": Schema.Struct({}) },
  },
  actions: panelActions((_context, selected) => State.locateSpan(selected)),
  actors: { debuggeeChanges, capture: captureSpanStack, expand: expandRemoteNode },
  states: {
    idle: {},
    capturing: {},
    captured: {},
    expanding: { schemas: { input: RemoteNodeRequest } },
    unavailable: {},
  },
}).createMachine({
  id: "spanStackPanel",
  context: { ...initialPanel, frames: [], ignoreList: [], ignoreListEnabled: true },
  invoke: { src: "debuggeeChanges" },
  on: {
    "DEBUGGEE.PAUSED": ({ event }) => ({
      target: ".capturing" as const,
      context: { ...State.cleared, pause: Option.some(event.pause) },
    }),
    "DEBUGGEE.RUNNING": { target: ".idle", context: State.cleared },
    "DEBUGGEE.DETACHED": { target: ".idle", context: State.cleared },
    "CURSOR.NEXT": ({ context }) => ({ context: cursorMoved(context, 1) }),
    "CURSOR.PREV": ({ context }) => ({ context: cursorMoved(context, -1) }),
    "TREE.RESIZED": ({ event }) => ({ context: { viewport: event.rows } }),
    "VIEWPORT.RESIZED": ({ event }) => ({ context: { body: event } }),
    "FACTS.CHANGED": ({ event }) => ({ context: { facts: event.facts } }),
    "IGNORE_LIST.TOGGLE": ({ context }) => ({ context: State.ignoreListToggled(context) }),
    "DETAILS.SCROLL_DOWN": (args) => ({ context: detailsMoved({ ...args, detailsOf: spanStackDetails, offset: 1 }) }),
    "DETAILS.SCROLL_UP": (args) => ({ context: detailsMoved({ ...args, detailsOf: spanStackDetails, offset: -1 }) }),
    "DETAILS.COPY": (args, enq) =>
      enq(args.actions.requestDetailsCopy, { ...args, params: detailsCopy({ ...args, detailsOf: spanStackDetails }) }),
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
          context: {
            pause: Option.some(event.output.pause),
            frames: event.output.frames,
            ignoreList: event.output.ignoreList,
            ...withTree(
              context,
              treeOf(State.visibleSpans(event.output.frames, event.output.ignoreList, context.ignoreListEnabled)),
            ),
          },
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
