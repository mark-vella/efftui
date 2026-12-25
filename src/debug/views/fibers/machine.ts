import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as Struct from "effect/Struct"

import { selectionEvents } from "@efftui/commands/CommandRequests.ts"
import { DebugControl } from "@efftui/debug/control.ts"
import { capturedRead, debuggeeChanges, DebuggeePause, expandRemoteNode } from "@efftui/debug/debuggee.ts"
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
  toggledNode,
  withTree,
} from "@efftui/debug/panel.ts"
import type { PanelContext } from "@efftui/debug/panel.ts"
import { asDebugProblem, failedProblem } from "@efftui/debug/problem.ts"
import {
  cursorRow,
  nested,
  node,
  NodeSubject,
  RemoteNodeRequest,
  treeOf,
  variableNodes,
  withCursorOn,
  withLoaded,
} from "@efftui/debug/tree.ts"
import type { TreeNode } from "@efftui/debug/tree.ts"
import { FiberId } from "@efftui/debugger/EffectDebugger.ts"
import type { FiberInfo } from "@efftui/debugger/EffectDebugger.ts"
import { createEffectLogic, setupEffect } from "@xstate/effect"

import { fiberOf, fibersDetails, firstSeen } from "./pane.ts"

const fiberLabel = (fiber: FiberInfo) =>
  [
    `Fiber#${fiber.id}`,
    fiber.interrupted ? " (interrupting)" : "",
    fiber.interruptible ? "" : " (uninterruptible)",
    fiber.current ? " (current)" : "",
  ].join("")

const metadataNodes = (key: string, fiber: FiberInfo) => [
  node({ key: `${key}/first-seen`, label: "First Seen", detail: firstSeen(fiber) }),
  node({ key: `${key}/seen-for`, label: "Seen For", detail: Duration.format(fiber.seenFor) }),
  node({ key: `${key}/interruptible`, label: "Interruptible", detail: String(fiber.interruptible) }),
  node({ key: `${key}/interrupted`, label: "Interrupted", detail: String(fiber.interrupted) }),
]

const fiberNode =
  (fibers: ReadonlyArray<FiberInfo>, parentKey: string) =>
  (fiber: FiberInfo): TreeNode => {
    const key = `${parentKey}/fiber/${fiber.id}`
    const children = Array.filter(fibers, (candidate) => Array.contains(fiber.children, candidate.id))

    return node({
      key,
      label: fiberLabel(fiber),
      detail: Option.getOrElse(fiber.span, () => ""),
      children: nested([
        ...metadataNodes(key, fiber),
        ...variableNodes(fiber.attributes, `${key}/attributes`),
        ...children.map(fiberNode(fibers, key)),
      ]),
      subject: NodeSubject.cases.Fiber.make({ fiber: Struct.omit(fiber, ["attributes"]) }),
    })
  }

export const fiberNodes = (fibers: ReadonlyArray<FiberInfo>) => fibers.map(fiberNode(fibers, "fibers"))

const captureFibers = createEffectLogic(
  capturedRead((authority) => authority.fibers(Option.none())).pipe(
    Effect.map(({ pause, value }) => ({ pause, nodes: fiberNodes(value) })),
  ),
)

const FiberToInterrupt = Schema.Struct({ id: FiberId, pause: DebuggeePause })

const interruptFiber = createEffectLogic({
  schemas: { input: FiberToInterrupt },
  effect: ({ input }) =>
    DebugControl.use((control) => control.interrupt({ ...input.pause, fiberId: input.id })).pipe(asDebugProblem),
})

const fiberAtCursor = (context: PanelContext) =>
  Option.all({
    id: cursorRow(context.tree).pipe(Option.flatMap(({ node: target }) => Option.map(fiberOf(target), ({ id }) => id))),
    pause: context.pause,
  })

const locateFiber = (_context: PanelContext, selected: TreeNode) =>
  Option.match(fiberOf(selected), {
    onNone: () => Result.fail(`${selected.label} has no source location`),
    onSome: ({ location }) => Result.fromOption(location, () => `${selected.label} is in no span with a location`),
  })

const currentKey = (roots: ReadonlyArray<TreeNode>) =>
  Option.map(
    Array.findFirst(roots, (root) => Option.exists(fiberOf(root), ({ current }) => current)),
    ({ key }) => key,
  )

const recaptured = (context: PanelContext, roots: ReadonlyArray<TreeNode>) => {
  const tree = { ...treeOf(roots), expanded: context.tree.expanded }

  return withTree(
    context,
    Option.match(detailsIdentity(context.tree), {
      onNone: () => withCursorOn(tree, currentKey(roots), 0),
      onSome: (key) => withCursorOn(tree, Option.some(key), context.tree.cursor),
    }),
  )
}

export const fibersPanelMachine = setupEffect({
  schemas: {
    context: Schema.Struct(PanelFields),
    events: { ...PanelEvents, ...selectionEvents, "FIBER.INTERRUPT": Schema.Struct({}) },
  },
  actions: panelActions(locateFiber),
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
          context: { ...recaptured(context, event.output.nodes), pause: Option.some(event.output.pause) },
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
          Option.match(fiberAtCursor(context), {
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
