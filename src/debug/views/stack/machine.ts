import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { selectionEvents } from "@efftui/commands/CommandRequests.ts"
import { AppConfig } from "@efftui/config/AppConfig.ts"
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
import { failedProblem } from "@efftui/debug/problem.ts"
import {
  cursorRow,
  leaf,
  nested,
  node,
  NodeSubject,
  RemoteNodeRequest,
  TreeNode,
  treeOf,
  variableNodes,
  withCursorOn,
  withLoaded,
} from "@efftui/debug/tree.ts"
import { SpanFrame } from "@efftui/debugger/EffectDebugger.ts"
import { shortLocationLabel } from "@efftui/editor/SourceLocation.ts"
import { createEffectLogic, setupEffect } from "@xstate/effect"

import { spanStackDetails } from "./pane.ts"

const spanStackIgnoreList = AppConfig.useSync(({ settings }) => settings.debug.spanStackIgnoreList)

const spanNode = SpanFrame.$match({
  Span: ({ spanId, traceId, name, location, attributes }) =>
    node({
      key: `span/${spanId}`,
      label: name,
      detail: Option.match(location, { onNone: () => "", onSome: shortLocationLabel }),
      children: nested(variableNodes(attributes, `span/${spanId}`)),
      subject: NodeSubject.cases.Span.make({ spanId, traceId, location }),
    }),
  ExternalSpan: ({ spanId, traceId }) =>
    node({
      key: `span/${spanId}`,
      label: "external span",
      detail: spanId,
      children: leaf,
      subject: NodeSubject.cases.ExternalSpan.make({ spanId, traceId }),
    }),
})

const captureSpanStack = createEffectLogic(
  Effect.all(
    {
      frames: capturedRead((authority) => authority.spanStack(Option.none())),
      ignoreList: spanStackIgnoreList,
    },
    { concurrency: 1 },
  ).pipe(
    Effect.map(({ frames, ignoreList }) => ({ pause: frames.pause, frames: frames.value.map(spanNode), ignoreList })),
  ),
)

const ignores = (patterns: ReadonlyArray<string>) => (frame: TreeNode) =>
  patterns.some((pattern) => new Bun.Glob(pattern).match(frame.label))

type Frame = { readonly frame: TreeNode; readonly index: number }

const ignoredRun = ([{ frame, index }, ...rest]: Array.NonEmptyReadonlyArray<Frame>) =>
  node({
    key: `ignored/${frame.key}`,
    label: "…ignored…",
    detail: "",
    children: leaf,
    subject: NodeSubject.cases.Ignored.make({ first: index, count: rest.length + 1 }),
  })

export const visibleSpans: {
  (patterns: ReadonlyArray<string>, enabled: boolean): (frames: ReadonlyArray<TreeNode>) => ReadonlyArray<TreeNode>
  (frames: ReadonlyArray<TreeNode>, patterns: ReadonlyArray<string>, enabled: boolean): ReadonlyArray<TreeNode>
} = Function.dual(
  3,
  (frames: ReadonlyArray<TreeNode>, patterns: ReadonlyArray<string>, enabled: boolean): ReadonlyArray<TreeNode> => {
    const ignored = ignores(patterns)

    return enabled
      ? Array.match(
          Array.map(frames, (frame, index): Frame => ({ frame, index })),
          {
            onEmpty: () => [],
            onNonEmpty: (spans) =>
              Array.groupWith(spans, (left, right) => ignored(left.frame) && ignored(right.frame)).map((run) =>
                ignored(run[0].frame) ? ignoredRun(run) : run[0].frame,
              ),
          },
        )
      : frames
  },
)

const SpanStackContext = Schema.Struct({
  ...PanelFields,
  frames: Schema.Array(TreeNode),
  ignoreList: Schema.Array(Schema.String),
  ignoreListEnabled: Schema.Boolean,
})

export type SpanStackContext = typeof SpanStackContext.Type

const locateSpan = (_context: SpanStackContext, selected: TreeNode) =>
  NodeSubject.guards.Span(selected.subject) && Option.isSome(selected.subject.location)
    ? Result.succeed(selected.subject.location.value)
    : Result.fail(`${selected.label} has no source location`)

const withRoots = (context: SpanStackContext, ignoreListEnabled: boolean) => {
  const roots = visibleSpans(context.frames, context.ignoreList, ignoreListEnabled)
  const key = Option.map(cursorRow(context.tree), ({ node: selected }) => selected.key)

  return {
    ignoreListEnabled,
    ...withTree(context, withCursorOn({ ...context.tree, roots }, key, context.tree.cursor)),
  }
}

const cleared = { ...clearedPanel, frames: [] }

export const spanStackPanelMachine = setupEffect({
  schemas: {
    context: SpanStackContext,
    events: { ...PanelEvents, ...selectionEvents, "IGNORE_LIST.TOGGLE": Schema.Struct({}) },
  },
  actions: panelActions(locateSpan),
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
      context: { ...cleared, pause: Option.some(event.pause) },
    }),
    "DEBUGGEE.RUNNING": { target: ".idle", context: cleared },
    "DEBUGGEE.DETACHED": { target: ".idle", context: cleared },
    "CURSOR.NEXT": ({ context }) => ({ context: cursorMoved(context, 1) }),
    "CURSOR.PREV": ({ context }) => ({ context: cursorMoved(context, -1) }),
    "TREE.RESIZED": ({ event }) => ({ context: { viewport: event.rows } }),
    "VIEWPORT.RESIZED": ({ event }) => ({ context: { body: event } }),
    "FACTS.CHANGED": ({ event }) => ({ context: { facts: event.facts } }),
    "IGNORE_LIST.TOGGLE": ({ context }) => ({ context: withRoots(context, !context.ignoreListEnabled) }),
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
              treeOf(visibleSpans(event.output.frames, event.output.ignoreList, context.ignoreListEnabled)),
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
