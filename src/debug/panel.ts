import * as Array from "effect/Array"
import * as Equal from "effect/Equal"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import type { StateValue } from "xstate"

import { scrollTopFor, Viewport } from "@efftui/app/scroll.ts"
import { CommandRequest, CommandRequests, selectionActions } from "@efftui/commands/CommandRequests.ts"
import { Copyable } from "@efftui/commands/selection.ts"
import type { Selected } from "@efftui/commands/selection.ts"
import { locationLabel } from "@efftui/editor/SourceLocation.ts"
import type { SourceLocation } from "@efftui/editor/SourceLocation.ts"
import * as Details from "@efftui/ui/details.ts"
import { detailsArea, isMeasured, split } from "@efftui/ui/layout-budget.ts"
import type { Split } from "@efftui/ui/layout-budget.ts"
import type { RowWindow } from "@efftui/ui/overflow.ts"

import { DebuggeeEvents, DebuggeePause } from "./debuggee.ts"
import { DebugFacts, unknownFacts } from "./pause.ts"
import { Problem } from "./problem.ts"
import { cursorRow, emptyTree, moveCursor, NodeSubject, Toggle, toggleAtCursor, Tree, visibleRows } from "./tree.ts"
import type { TreeNode, TreeRow } from "./tree.ts"

const NoPayload = Schema.Struct({})

export const PanelEvents = {
  ...DebuggeeEvents,
  "CURSOR.NEXT": NoPayload,
  "CURSOR.PREV": NoPayload,
  "NODE.TOGGLE": NoPayload,
  "TREE.RESIZED": Schema.Struct({ rows: Schema.Int }),
  "VIEWPORT.RESIZED": Viewport,
  "DETAILS.SCROLL_DOWN": NoPayload,
  "DETAILS.SCROLL_UP": NoPayload,
  "DETAILS.COPY": NoPayload,
  "FACTS.CHANGED": Schema.Struct({ facts: DebugFacts }),
}

export const PanelFields = {
  tree: Tree,
  pause: Schema.Option(DebuggeePause),
  problem: Schema.Option(Problem),
  scroll: Schema.Int,
  viewport: Schema.Int,
  body: Viewport,
  details: Details.LineCursor,
  facts: DebugFacts,
}

export type PanelContext = {
  readonly tree: Tree
  readonly pause: Option.Option<DebuggeePause>
  readonly problem: Option.Option<Problem>
  readonly scroll: number
  readonly viewport: number
  readonly body: Viewport
  readonly details: Details.LineCursor
  readonly facts: DebugFacts
}

export const clearedPanel = {
  tree: emptyTree,
  pause: Option.none<DebuggeePause>(),
  problem: Option.none<Problem>(),
  scroll: 0,
  details: Details.cursorAtTop,
}

export const initialPanel = { ...clearedPanel, viewport: 0, body: { columns: 0, rows: 0 }, facts: unknownFacts }

export const detailsIdentity = (tree: Tree): Option.Option<string> =>
  Option.map(cursorRow(tree), ({ node }) => node.key)

type ShownTree = Pick<PanelContext, "tree" | "details">

export const withTree: {
  (tree: Tree): (context: PanelContext) => ShownTree
  (context: PanelContext, tree: Tree): ShownTree
} = Function.dual(2, (context: PanelContext, tree: Tree): ShownTree => ({
  tree,
  details: Equal.equals(detailsIdentity(context.tree), detailsIdentity(tree)) ? context.details : Details.cursorAtTop,
}))

const shownScroll = ({ tree, scroll, viewport }: PanelContext) =>
  scrollTopFor(scroll, tree.cursor, visibleRows(tree).length, viewport)

type MovedCursor = Pick<PanelContext, "tree" | "details" | "scroll">

export const cursorMoved: {
  (offset: number): (context: PanelContext) => MovedCursor
  (context: PanelContext, offset: number): MovedCursor
} = Function.dual(2, (context: PanelContext, offset: number): MovedCursor => {
  const tree = moveCursor(context.tree, offset)

  return {
    ...withTree(context, tree),
    scroll: scrollTopFor(shownScroll(context), tree.cursor, visibleRows(tree).length, context.viewport),
  }
})

export const toggledNode = (context: PanelContext) =>
  Toggle.$match(toggleAtCursor(context.tree), {
    Collapse: ({ tree }) => ({ context: { tree } }),
    Expand: ({ tree }) => ({ context: { tree } }),
    Load: ({ key, objectId }) =>
      Option.match(context.pause, {
        onNone: () => undefined,
        onSome: ({ pauseGeneration }) => ({
          target: "expanding" as const,
          input: { key, objectId, pauseGeneration },
        }),
      }),
    Nothing: () => undefined,
  })

const shownValue = (node: TreeNode): Option.Option<Copyable> =>
  node.detail === "" ? Option.none() : Option.some({ name: node.label, text: node.detail })

const copyOf = (node: TreeNode) =>
  NodeSubject.match(node.subject, {
    Span: ({ location }) =>
      Option.match(location, {
        onNone: () => shownValue(node),
        onSome: (located) => Option.some({ name: `the location of ${node.label}`, text: locationLabel(located) }),
      }),
    Value: () => shownValue(node),
    Fiber: () => shownValue(node),
    ExternalSpan: () => shownValue(node),
    Ignored: () => Option.none<Copyable>(),
    PauseOnDefects: () => shownValue(node),
  })

type Locate<Context> = (context: Context, node: TreeNode) => Result.Result<SourceLocation, string>

/**
 * The row under a debug pane's cursor for copy and reveal: a row with a source copies its whole location, any other
 * row the value it shows, and a row that shows no value copies nothing. `locate` says where its source is or why it has
 * none.
 */
const panelSelected =
  <Context extends PanelContext>(locate: Locate<Context>) =>
  (context: Context): Option.Option<Selected> =>
    Option.map(cursorRow(context.tree), ({ node }) => ({ copy: copyOf(node), location: locate(context, node) }))

export const PanelPhase = Schema.Literals(["waiting", "capturing", "captured", "unavailable"])

export type PanelPhase = typeof PanelPhase.Type

export const PanelState = Schema.Literals([
  "idle",
  "capturing",
  "captured",
  "toggling",
  "expanding",
  "interrupting",
  "unavailable",
])

export type PanelState = typeof PanelState.Type

const statePhases = {
  idle: "waiting",
  capturing: "capturing",
  captured: "captured",
  toggling: "captured",
  expanding: "captured",
  interrupting: "captured",
  unavailable: "unavailable",
} as const satisfies { readonly [State in PanelState]: PanelPhase }

export const phaseOf = (value: PanelState): PanelPhase => statePhases[value]

const decodePanelState = Schema.decodeUnknownResult(PanelState)

const decodeState = (value: StateValue) => Result.getOrThrow(decodePanelState(value))

const panelLayout = (context: PanelContext): Split => split(context.body, "debug")

export const detailsColumns = (context: PanelContext) =>
  isMeasured(context.body) ? detailsArea(panelLayout(context)).columns : Number.POSITIVE_INFINITY

export type DetailsOf<Context> = (at: { readonly context: Context; readonly phase: PanelPhase }) => Details.DetailsView

type DetailsArgs<Context> = {
  readonly context: Context
  readonly value: StateValue
  readonly detailsOf: DetailsOf<Context>
}

export const detailsMoved = <Context extends PanelContext>({
  context,
  value,
  detailsOf,
  offset,
}: DetailsArgs<Context> & { readonly offset: number }) => ({
  details: Details.movedCursor(
    context.details,
    detailsOf({ context, phase: phaseOf(decodeState(value)) }).full,
    detailsArea(panelLayout(context)).rows,
    offset,
  ),
})

export const detailsCopy = <Context extends PanelContext>({
  context,
  value,
  detailsOf,
}: DetailsArgs<Context>): Option.Option<Copyable> =>
  Details.copyAtCursor(context.details, detailsOf({ context, phase: phaseOf(decodeState(value)) }).full)

const decodeCopy = Schema.decodeUnknownOption(Schema.Option(Copyable))

export const panelActions = <Context extends PanelContext>(locate: Locate<Context>) => ({
  ...selectionActions(panelSelected(locate)),
  requestDetailsCopy: ({ params }: { readonly params?: unknown }) =>
    CommandRequests.use((requests) =>
      requests.request(
        CommandRequest.cases.Copy.make({
          selected: Option.some({
            copy: Option.flatten(decodeCopy(params)),
            location: Result.fail("details lines have no source location"),
          }),
        }),
      ),
    ),
})

export type PanelPane = {
  readonly phase: PanelPhase
  readonly layout: Split
  readonly window: ReadonlyArray<TreeRow>
  readonly cursorInWindow: number
  readonly rows: RowWindow
  readonly problem: Option.Option<Problem>
  readonly details: Details.DetailsView
  readonly detailsTop: number
  readonly detailsCursor: Option.Option<number>
}

type PanelSnapshot<Context> = { readonly context: Context; readonly value: PanelState }

export const panelPane =
  <Context extends PanelContext>(detailsOf: DetailsOf<Context>) =>
  ({ context, value }: PanelSnapshot<Context>): PanelPane => {
    const rows = visibleRows(context.tree)
    const top = shownScroll(context)
    const window = Array.take(Array.drop(rows, top), context.viewport)
    const phase = phaseOf(value)
    const details = detailsOf({ context, phase })

    return {
      phase,
      layout: panelLayout(context),
      window,
      cursorInWindow: context.tree.cursor - top,
      rows: {
        first: top,
        shown: window.length,
        total: rows.length,
        selected: Option.map(cursorRow(context.tree), () => context.tree.cursor),
      },
      problem: context.problem,
      details,
      detailsTop: Details.shownOffset(context.details.top, details.full.length, detailsArea(panelLayout(context)).rows),
      detailsCursor: Details.cursorLine(context.details, details.full),
    }
  }
