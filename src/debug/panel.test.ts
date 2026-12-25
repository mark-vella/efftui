import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"

import * as Panel from "./panel.ts"
import { CurrentFiber, PauseNotice } from "./pause.ts"
import type { DebugFacts } from "./pause.ts"
import { node, treeOf } from "./tree.ts"

const unknownFacts: DebugFacts = {
  notice: PauseNotice.cases.Detached.make({ agentEnded: Option.none() }),
  current: CurrentFiber.cases.Unread.make({}),
  heldElsewhere: false,
}

const tenRows: Panel.PanelContext = {
  ...Panel.startingPanel,
  facts: unknownFacts,
  tree: treeOf(Array.makeBy(10, (index) => node({ key: `row/${index}`, label: `row ${index}`, detail: "" }))),
  viewport: 4,
}

const moved = (context: Panel.PanelContext, offsets: ReadonlyArray<number>) =>
  Array.reduce(offsets, context, (current, offset) => ({ ...current, ...Panel.cursorMoved(current, offset) }))

const shown = (context: Panel.PanelContext) => {
  const view = Function.pipe(
    { context, value: "captured" },
    Panel.panelPane(() => ({ title: "", full: [], summary: [] })),
  )

  return { window: Array.map(view.window, (row) => row.node.label), cursorInWindow: view.cursorInWindow }
}

describe("panel scrolling", () => {
  test("moving up from the bottom row keeps the window still and moves the cursor inside it", () => {
    const atBottom = moved(
      tenRows,
      Array.makeBy(9, () => 1),
    )

    expect(shown(atBottom)).toEqual({ window: ["row 6", "row 7", "row 8", "row 9"], cursorInWindow: 3 })
    expect(shown(moved(atBottom, [-1]))).toEqual({
      window: ["row 6", "row 7", "row 8", "row 9"],
      cursorInWindow: 2,
    })
  })
})

const deepAt = (line: number) => ({ line, top: 0 })

const cursorOn = (context: Panel.PanelContext, cursor: number): Panel.PanelContext => ({
  ...context,
  tree: { ...context.tree, cursor },
  details: deepAt(5),
})

describe("the details cursor of a debug pane", () => {
  test("starts over whenever the selected row changes, and stays whenever it does not", () => {
    const outcomes = Array.flatMap(Array.range(0, 9), (from) =>
      Array.map([-3, -1, 0, 1, 4], (offset) => {
        const before = cursorOn(tenRows, from)
        const after = Panel.cursorMoved(before, offset)
        const selectionMoved = after.tree.cursor !== from

        return after.details.line === (selectionMoved ? 0 : 5)
      }),
    )

    expect(Array.every(outcomes, (kept) => kept)).toBe(true)
    expect([
      Panel.cursorMoved(cursorOn(tenRows, 0), -1).details,
      Panel.cursorMoved(cursorOn(tenRows, 3), 1).details,
    ]).toEqual([deepAt(5), { line: 0, top: 0 }])
  })

  test("a new capture keeps it on the same row key, and drops it when the row is gone or another one is selected", () => {
    const selected = cursorOn(tenRows, 4)
    const reordered = treeOf(Array.reverse(selected.tree.roots))

    expect([
      Panel.withTree(selected, { ...reordered, cursor: 5 }).details,
      Panel.withTree(selected, { ...reordered, cursor: 4 }).details,
      Panel.withTree(selected, treeOf([])).details,
    ]).toEqual([deepAt(5), { line: 0, top: 0 }, { line: 0, top: 0 }])
  })
})
