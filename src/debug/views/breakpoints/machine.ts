import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

import { selectionEvents } from "@efftui/commands/CommandRequests.ts"
import { DebugControl } from "@efftui/debug/control.ts"
import { capturedRead, debuggeeChanges, expandRemoteNode, pauseOnDefectsChanges } from "@efftui/debug/debuggee.ts"
import {
  cursorMoved,
  detailsCopy,
  detailsMoved,
  initialPanel,
  panelActions,
  PanelEvents,
  toggledNode,
} from "@efftui/debug/panel.ts"
import { asDebugProblem, failedProblem } from "@efftui/debug/problem.ts"
import type { DebugProblem } from "@efftui/debug/problem.ts"
import { RemoteNodeRequest, variableNodes, withLoaded } from "@efftui/debug/tree.ts"
import { AttachmentGeneration } from "@efftui/debugger/DebugAuthority.ts"
import { createEffectLogic, setupEffect } from "@xstate/effect"
import type { EffectFailure } from "@xstate/effect"

import { breakpointsDetails } from "./pane.ts"
import * as State from "./state.ts"

const PauseOnDefectsRequest = Schema.Struct({ attachmentGeneration: AttachmentGeneration, enabled: Schema.Boolean })

const setPauseOnDefects = createEffectLogic({
  schemas: { input: PauseOnDefectsRequest },
  effect: ({ input }) => DebugControl.use((control) => control.setPauseOnDefects(input)).pipe(asDebugProblem),
})

const captureReveal = createEffectLogic(
  capturedRead((authority) => authority.reveal(Option.none())).pipe(
    Effect.map(({ pause, value }) => ({
      pause,
      reveal: { location: value.location, values: variableNodes(value.values, "reveal") },
    })),
  ),
)

const togglingOr = <T, Target extends "toggling" | ".toggling">(
  target: Target,
  context: State.BreakpointsContext,
  patch: Partial<State.BreakpointsContext>,
  otherwise: T,
) =>
  Option.match(State.toggleOf({ ...context, ...patch }), {
    onNone: () => otherwise,
    onSome: (input) => ({
      target,
      reenter: true,
      input,
      context: { ...patch, toggleRequested: false },
    }),
  })

const settled = (context: State.BreakpointsContext, patch: Partial<State.BreakpointsContext>) =>
  context.toggleRequested
    ? togglingOr("toggling", context, patch, {
        target: "captured" as const,
        context: { ...patch, toggleRequested: false },
      })
    : { target: "captured" as const, context: patch }

const failed =
  (target: "captured" | "unavailable") =>
  ({
    context,
    event,
  }: {
    readonly context: State.BreakpointsContext
    readonly event: { readonly error: EffectFailure<DebugProblem> }
  }) => {
    const problem = Option.some(failedProblem(event.error).problem)

    return context.toggleRequested
      ? togglingOr("toggling", context, { problem }, { target, context: { problem, toggleRequested: false } })
      : { target, context: { problem } }
  }

const requestToggle = ({ context }: { readonly context: State.BreakpointsContext }) => ({
  context: { toggleRequested: !context.toggleRequested },
})

const toggleNow = ({ context }: { readonly context: State.BreakpointsContext }) =>
  togglingOr("toggling", context, {}, undefined)

export const breakpointsPanelMachine = setupEffect({
  schemas: {
    context: State.BreakpointsContext,
    events: {
      ...PanelEvents,
      ...selectionEvents,
      "PAUSE_ON_DEFECTS.TOGGLE": Schema.Struct({}),
      "PAUSE_ON_DEFECTS.CHANGED": Schema.Struct({ enabled: Schema.Option(Schema.Boolean) }),
    },
  },
  actions: panelActions(State.locateDefect),
  actors: {
    debuggeeChanges,
    pauseOnDefectsChanges,
    toggle: setPauseOnDefects,
    capture: captureReveal,
    expand: expandRemoteNode,
  },
  states: {
    idle: {},
    capturing: {},
    captured: {},
    toggling: { schemas: { input: PauseOnDefectsRequest } },
    expanding: { schemas: { input: RemoteNodeRequest } },
    unavailable: {},
  },
}).createMachine({
  id: "breakpointsPanel",
  context: { ...initialPanel, ...State.detached },
  invoke: [{ src: "debuggeeChanges" }, { src: "pauseOnDefectsChanges" }],
  on: {
    "DEBUGGEE.PAUSED": ({ event }) => ({
      target: ".capturing" as const,
      context: {
        reveal: Option.none(),
        problem: Option.none(),
        pause: Option.some(event.pause),
        attachment: Option.some(event.pause.attachmentGeneration),
      },
    }),
    "DEBUGGEE.RUNNING": ({ context, event }) => {
      const resumed = {
        ...State.rebuilt({ ...context, reveal: Option.none() }),
        pause: Option.none(),
        attachment: Option.some(event.attachmentGeneration),
      }

      return context.toggleRequested
        ? togglingOr(".toggling", context, resumed, {
            target: ".captured" as const,
            context: { ...resumed, toggleRequested: false },
          })
        : { target: ".captured" as const, context: resumed }
    },
    "DEBUGGEE.DETACHED": { target: ".idle", context: State.detached },
    "PAUSE_ON_DEFECTS.CHANGED": ({ context, event }) => ({
      context: State.rebuilt({ ...context, pauseOnDefects: event.enabled }),
    }),
    "CURSOR.NEXT": ({ context }) => ({ context: cursorMoved(context, 1) }),
    "CURSOR.PREV": ({ context }) => ({ context: cursorMoved(context, -1) }),
    "TREE.RESIZED": ({ event }) => ({ context: { viewport: event.rows } }),
    "VIEWPORT.RESIZED": ({ event }) => ({ context: { body: event } }),
    "FACTS.CHANGED": ({ event }) => ({ context: { facts: event.facts } }),
    "DETAILS.SCROLL_DOWN": (args) => ({ context: detailsMoved({ ...args, detailsOf: breakpointsDetails, offset: 1 }) }),
    "DETAILS.SCROLL_UP": (args) => ({ context: detailsMoved({ ...args, detailsOf: breakpointsDetails, offset: -1 }) }),
    "DETAILS.COPY": (args, enq) =>
      enq(args.actions.requestDetailsCopy, {
        ...args,
        params: detailsCopy({ ...args, detailsOf: breakpointsDetails }),
      }),
    "VALUE.COPY": (args, enq) => enq(args.actions.requestCopy, args),
    "LOCATION.REVEAL": (args, enq) => enq(args.actions.requestReveal, args),
  },
  initial: "idle",
  states: {
    idle: {},
    capturing: {
      on: { "PAUSE_ON_DEFECTS.TOGGLE": requestToggle },
      invoke: {
        src: "capture",
        onDone: ({ context, event }) =>
          settled(context, {
            ...State.rebuilt({ ...context, reveal: Option.some(event.output.reveal) }),
            pause: Option.some(event.output.pause),
            attachment: Option.some(event.output.pause.attachmentGeneration),
          }),
        onError: failed("unavailable"),
      },
    },
    captured: {
      on: {
        "PAUSE_ON_DEFECTS.TOGGLE": toggleNow,
        "NODE.TOGGLE": (args) =>
          State.onPauseOnDefectsRow(args.context.tree) ? toggleNow(args) : toggledNode(args.context),
      },
    },
    toggling: {
      on: { "PAUSE_ON_DEFECTS.TOGGLE": requestToggle },
      invoke: {
        src: "toggle",
        input: ({ input }) => input,
        onDone: ({ context }) => settled(context, {}),
        onError: ({ context, event }) => ({
          target: Option.isSome(context.reveal) || Option.isNone(context.pause) ? "captured" : "unavailable",
          context: { problem: Option.some(failedProblem(event.error).problem), toggleRequested: false },
        }),
      },
    },
    expanding: {
      on: { "PAUSE_ON_DEFECTS.TOGGLE": requestToggle },
      invoke: {
        src: "expand",
        input: ({ input }) => input,
        onDone: ({ context, event }) =>
          settled(context, { tree: withLoaded(context.tree, event.output.key, event.output.nodes) }),
        onError: failed("captured"),
      },
    },
    unavailable: {
      on: { "PAUSE_ON_DEFECTS.TOGGLE": toggleNow },
    },
  },
})
