import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { selectionEvents } from "@efftui/commands/CommandRequests.ts"
import { DebugControl } from "@efftui/debug/control.ts"
import { capturedRead, debuggeeChanges, expandRemoteNode, pauseOnDefectsChanges } from "@efftui/debug/debuggee.ts"
import {
  clearedPanel,
  cursorMoved,
  detailsCopy,
  detailsIdentity,
  detailsMoved,
  initialPanel,
  panelActions,
  PanelEvents,
  PanelFields,
  phaseOf,
  toggledNode,
  withTree,
} from "@efftui/debug/panel.ts"
import type { PanelState } from "@efftui/debug/panel.ts"
import { DefectCheck } from "@efftui/debug/pause.ts"
import { asDebugProblem, failedProblem, problemText } from "@efftui/debug/problem.ts"
import type { DebugProblem } from "@efftui/debug/problem.ts"
import type { Tree } from "@efftui/debug/tree.ts"
import {
  cursorRow,
  leaf,
  node,
  NodeSubject,
  RemoteNodeRequest,
  TreeNode,
  variableNodes,
  withCursorOn,
  withLoaded,
} from "@efftui/debug/tree.ts"
import { AttachmentGeneration } from "@efftui/debugger/DebugAuthority.ts"
import { SourceLocation } from "@efftui/editor/SourceLocation.ts"
import { createEffectLogic, setupEffect } from "@xstate/effect"
import type { EffectFailure } from "@xstate/effect"

import { breakpointsDetails, defectLocation } from "./pane.ts"

const pauseOnDefectsNode = (enabled: boolean) =>
  node({
    key: "pause-on-defects",
    label: `${enabled ? "☑" : "☐"} Pause debug on defects`,
    detail: "",
    children: leaf,
    subject: NodeSubject.cases.PauseOnDefects.make({}),
  })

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

const Reveal = Schema.Struct({ location: Schema.Option(SourceLocation), values: Schema.Array(TreeNode) })

type Reveal = typeof Reveal.Type

const BreakpointsContext = Schema.Struct({
  ...PanelFields,
  attachment: Schema.Option(AttachmentGeneration),
  pauseOnDefects: Schema.Option(Schema.Boolean),
  toggleRequested: Schema.Boolean,
  reveal: Schema.Option(Reveal),
})

export type BreakpointsContext = typeof BreakpointsContext.Type

const locateDefect = (context: BreakpointsContext) =>
  Result.fromOption(defectLocation(context), () => "The pause has no defect location")

export const defectCheck = ({ context, value }: { readonly context: BreakpointsContext; readonly value: PanelState }) =>
  phaseOf(value) === "unavailable" || (Option.isNone(context.reveal) && Option.isSome(context.problem))
    ? DefectCheck.cases.Failed.make({ problem: problemText(context.problem) })
    : Option.match(context.reveal, {
        onNone: () => DefectCheck.cases.Checking.make({}),
        onSome: ({ location, values }): DefectCheck =>
          Array.isReadonlyArrayNonEmpty(values)
            ? DefectCheck.cases.Defect.make({ location })
            : DefectCheck.cases.NoDefect.make({}),
      })

const rebuilt = (
  context: BreakpointsContext,
  pauseOnDefects: Option.Option<boolean>,
  reveal: Option.Option<Reveal>,
) => {
  const values = Option.match(reveal, { onNone: () => [], onSome: ({ values: revealed }) => revealed })
  const roots = [...pauseOnDefects.pipe(Option.map(pauseOnDefectsNode), Option.toArray), ...values]

  return {
    pauseOnDefects,
    reveal,
    ...withTree(context, withCursorOn({ ...context.tree, roots }, detailsIdentity(context.tree), context.tree.cursor)),
  }
}

const toggleOf = (context: BreakpointsContext) =>
  Option.all({ attachmentGeneration: context.attachment, enabled: context.pauseOnDefects }).pipe(
    Option.map(({ attachmentGeneration, enabled }) => ({ attachmentGeneration, enabled: !enabled })),
  )

const togglingOr = <T, Target extends "toggling" | ".toggling">(
  target: Target,
  context: BreakpointsContext,
  patch: Partial<BreakpointsContext>,
  otherwise: T,
) =>
  Option.match(toggleOf({ ...context, ...patch }), {
    onNone: () => otherwise,
    onSome: (input) => ({
      target,
      reenter: true,
      input,
      context: { ...patch, toggleRequested: false },
    }),
  })

const settled = (context: BreakpointsContext, patch: Partial<BreakpointsContext>) =>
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
    readonly context: BreakpointsContext
    readonly event: { readonly error: EffectFailure<DebugProblem> }
  }) => {
    const problem = Option.some(failedProblem(event.error).problem)

    return context.toggleRequested
      ? togglingOr("toggling", context, { problem }, { target, context: { problem, toggleRequested: false } })
      : { target, context: { problem } }
  }

const requestToggle = ({ context }: { readonly context: BreakpointsContext }) => ({
  context: { toggleRequested: !context.toggleRequested },
})

const toggleNow = ({ context }: { readonly context: BreakpointsContext }) =>
  togglingOr("toggling", context, {}, undefined)

const onPauseOnDefectsRow = (tree: Tree) =>
  Option.exists(cursorRow(tree), ({ node: target }) => NodeSubject.guards.PauseOnDefects(target.subject))

const detached = {
  ...clearedPanel,
  attachment: Option.none<AttachmentGeneration>(),
  pauseOnDefects: Option.none<boolean>(),
  toggleRequested: false,
  reveal: Option.none<Reveal>(),
}

export const breakpointsPanelMachine = setupEffect({
  schemas: {
    context: BreakpointsContext,
    events: {
      ...PanelEvents,
      ...selectionEvents,
      "PAUSE_ON_DEFECTS.TOGGLE": Schema.Struct({}),
      "PAUSE_ON_DEFECTS.CHANGED": Schema.Struct({ enabled: Schema.Option(Schema.Boolean) }),
    },
  },
  actions: panelActions(locateDefect),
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
  context: { ...initialPanel, ...detached },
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
        ...rebuilt(context, context.pauseOnDefects, Option.none()),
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
    "DEBUGGEE.DETACHED": { target: ".idle", context: detached },
    "PAUSE_ON_DEFECTS.CHANGED": ({ context, event }) => ({ context: rebuilt(context, event.enabled, context.reveal) }),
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
            ...rebuilt(context, context.pauseOnDefects, Option.some(event.output.reveal)),
            pause: Option.some(event.output.pause),
            attachment: Option.some(event.output.pause.attachmentGeneration),
          }),
        onError: failed("unavailable"),
      },
    },
    captured: {
      on: {
        "PAUSE_ON_DEFECTS.TOGGLE": toggleNow,
        "NODE.TOGGLE": (args) => (onPauseOnDefectsRow(args.context.tree) ? toggleNow(args) : toggledNode(args.context)),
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
