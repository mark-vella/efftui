import * as Array from "effect/Array"
import * as Equal from "effect/Equal"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as UiSchema from "effect/ui/UiSchema"

import { scrollTopFor, Viewport } from "@efftui/app/scroll.ts"
import type { Copyable, Selected } from "@efftui/commands/selection.ts"
import { locationLabel } from "@efftui/editor/SourceLocation.ts"
import type { SourceLocation } from "@efftui/editor/SourceLocation.ts"
import * as Details from "@efftui/ui/details.ts"
import * as LayoutBudget from "@efftui/ui/layout-budget.ts"
import type { RowWindow } from "@efftui/ui/overflow.ts"

import { Debuggee, DebuggeePause } from "./debuggee.ts"
import type { DebugFacts } from "./pause.ts"
import { Problem } from "./problem.ts"
import * as DebugTree from "./tree.ts"

export type PanelPhase = typeof PanelPhase.Type

export const PanelPhase = Schema.Literals(["waiting", "capturing", "captured", "unavailable"])

export type PanelState = typeof PanelState.Type

export const PanelState = Schema.Literals([
  "idle",
  "capturing",
  "captured",
  "toggling",
  "expanding",
  "interrupting",
  "unavailable",
])

export type PanelModel = typeof PanelModel.Type

/** What a debug pane keeps: the tree of the pause it last read, and what it is doing with it. */
export const PanelModel = Schema.Struct({
  tree: DebugTree.Tree,
  pause: DebuggeePause.pipe(Schema.Option),
  problem: Problem.pipe(Schema.Option),
  scroll: Schema.Int,
  viewport: Schema.Int,
  body: Viewport,
  details: Details.LineCursor,
  stage: PanelState,
})

/** What a pane keeps, without what it is doing, beside the facts it reads of the session. */
export type InSession<Model extends PanelModel> = Omit<Model, "stage"> & { readonly facts: DebugFacts }

export type PanelContext = InSession<PanelModel>

/** The messages every debug pane handles. */
export const panelMessages = {
  ChangedDebuggee: { debuggee: Debuggee },
  FailedCapture: { problem: Problem },
  LoadedNode: { key: Schema.String, nodes: Schema.Array(DebugTree.TreeNode) },
  FailedLoadNode: { problem: Problem },
  MovedCursor: { by: Schema.Int },
  PressedToggle: {},
  MovedDetails: { by: Schema.Int },
  PressedCopy: {},
  PressedReveal: {},
  ResizedTree: { rows: Schema.Int },
  ResizedBody: { body: Viewport },
}

export type PanelMessage = typeof PanelMessage.Type

export const PanelMessage = UiSchema.TaggedEnum(panelMessages)

export const clearedPanel = {
  tree: DebugTree.emptyTree,
  pause: Option.none<DebuggeePause>(),
  problem: Option.none<Problem>(),
  scroll: 0,
  details: Details.cursorAtTop,
}

export const detailsIdentity = (tree: DebugTree.Tree): Option.Option<string> =>
  DebugTree.cursorRow(tree).pipe(Option.map((row) => row.node.key))

type ShownTree = Pick<PanelContext, "tree" | "details">

export const withTree: {
  (tree: DebugTree.Tree): (context: PanelContext) => ShownTree
  (context: PanelContext, tree: DebugTree.Tree): ShownTree
} = Function.dual(2, (context: PanelContext, tree: DebugTree.Tree): ShownTree => ({
  tree,
  details: Equal.equals(detailsIdentity(context.tree), detailsIdentity(tree)) ? context.details : Details.cursorAtTop,
}))

const shownScroll = (context: PanelContext) =>
  scrollTopFor(context.scroll, {
    selectedIndex: context.tree.cursor,
    rowCount: DebugTree.visibleRows(context.tree).length,
    viewportRows: context.viewport,
  })

type MovedCursor = Pick<PanelContext, "tree" | "details" | "scroll">

export const cursorMoved: {
  (offset: number): (context: PanelContext) => MovedCursor
  (context: PanelContext, offset: number): MovedCursor
} = Function.dual(2, (context: PanelContext, offset: number): MovedCursor => {
  const tree = DebugTree.moveCursor(context.tree, offset)

  return {
    ...withTree(context, tree),
    scroll: scrollTopFor(shownScroll(context), {
      selectedIndex: tree.cursor,
      rowCount: DebugTree.visibleRows(tree).length,
      viewportRows: context.viewport,
    }),
  }
})

export const startingPanel: PanelModel = {
  ...clearedPanel,
  viewport: 0,
  body: { columns: 0, rows: 0 },
  stage: "idle",
}

/** A pane whose program detached or runs on: it has nothing to show. */
export const unpausedPanel = { ...clearedPanel, stage: "idle" } as const

/** A pane that reads a new pause. */
export const pausedPanel = (pause: DebuggeePause) =>
  ({ ...clearedPanel, stage: "capturing", pause: Option.some(pause) }) as const

type Toggled = {
  readonly panel: Partial<Pick<PanelModel, "tree" | "stage">>
  readonly load: Option.Option<typeof DebugTree.RemoteNodeRequest.Type>
}

const shown = (tree: DebugTree.Tree): Toggled => ({ panel: { tree }, load: Option.none() })

const untoggled: Toggled = { panel: {}, load: Option.none() }

/** The pane once the row under its cursor is expanded or collapsed, and the children it has to load for that first. */
export const rowToggled = (panel: PanelModel): Toggled =>
  panel.stage === "captured"
    ? DebugTree.Toggle.$match(DebugTree.toggleAtCursor(panel.tree), {
        Collapse: (collapse) => shown(collapse.tree),
        Expand: (expand) => shown(expand.tree),
        Load: (load) =>
          Option.match(panel.pause, {
            onNone: () => untoggled,
            onSome: (pause) => ({
              panel: { stage: "expanding" as const },
              load: Option.some({ key: load.key, objectId: load.objectId, pauseGeneration: pause.pauseGeneration }),
            }),
          }),
        Nothing: () => untoggled,
      })
    : untoggled

const shownValue = (node: DebugTree.TreeNode): Option.Option<Copyable> =>
  node.detail === "" ? Option.none() : Option.some({ name: node.label, text: node.detail })

const copyOf = (node: DebugTree.TreeNode) =>
  DebugTree.NodeSubject.match(node.subject, {
    Span: (span) =>
      Option.match(span.location, {
        onNone: () => shownValue(node),
        onSome: (located) => Option.some({ name: `the location of ${node.label}`, text: locationLabel(located) }),
      }),
    Value: () => shownValue(node),
    Fiber: () => shownValue(node),
    ExternalSpan: () => shownValue(node),
    Ignored: () => Option.none<Copyable>(),
    PauseOnDefects: () => shownValue(node),
  })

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

const panelLayout = (context: PanelContext): LayoutBudget.Split => LayoutBudget.split(context.body, "debug")

export const detailsColumns = (context: PanelContext) =>
  LayoutBudget.isMeasured(context.body)
    ? LayoutBudget.detailsArea(panelLayout(context)).columns
    : Number.POSITIVE_INFINITY

export type DetailsOf<Context> = (at: { readonly context: Context; readonly phase: PanelPhase }) => Details.DetailsView

type DetailsArgs<Context> = {
  readonly context: Context
  readonly value: PanelState
  readonly detailsOf: DetailsOf<Context>
}

export const detailsMoved = <Context extends PanelContext>(
  moved: DetailsArgs<Context> & { readonly offset: number },
) => {
  const { context, value, detailsOf, offset } = moved

  return {
    details: Details.movedCursor(context.details, {
      lines: detailsOf({ context, phase: phaseOf(value) }).full,
      rows: LayoutBudget.detailsArea(panelLayout(context)).rows,
      offset,
    }),
  }
}

export const detailsCopy = <Context extends PanelContext>(
  shownDetails: DetailsArgs<Context>,
): Option.Option<Copyable> => {
  const { context, value, detailsOf } = shownDetails

  return Details.copyAtCursor(context.details, detailsOf({ context, phase: phaseOf(value) }).full)
}

/** The details line under the cursor of the details, which copy takes while they have the focus. */
export const selectedLine = <Context extends PanelContext>(shownDetails: {
  readonly context: Context
  readonly value: PanelState
  readonly detailsOf: DetailsOf<Context>
}): Selected => ({
  copy: detailsCopy(shownDetails),
  location: Result.fail("details lines have no source location"),
})

/** The row under the cursor for copy and reveal. `locate` says where its source is or why it has none. */
export const selectedRow = (row: {
  readonly tree: DebugTree.Tree
  readonly locate: (node: DebugTree.TreeNode) => Result.Result<SourceLocation, string>
}): Option.Option<Selected> =>
  DebugTree.cursorRow(row.tree).pipe(
    Option.map((selected) => ({ copy: copyOf(selected.node), location: row.locate(selected.node) })),
  )

export type PanelPane = {
  readonly phase: PanelPhase
  readonly layout: LayoutBudget.Split
  readonly window: ReadonlyArray<DebugTree.TreeRow>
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
  (snapshot: PanelSnapshot<Context>): PanelPane => {
    const { context, value } = snapshot

    const rows = DebugTree.visibleRows(context.tree)
    const top = shownScroll(context)
    const window = Function.pipe(rows, Array.drop(top), Array.take(context.viewport))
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
        selected: DebugTree.cursorRow(context.tree).pipe(Option.as(context.tree.cursor)),
      },
      problem: context.problem,
      details,
      detailsTop: Details.shownOffset(
        context.details.top,
        details.full.length,
        LayoutBudget.detailsArea(panelLayout(context)).rows,
      ),
      detailsCursor: Details.cursorLine(context.details, details.full),
    }
  }
