import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"

import { cursorMoved, initialPanel, panelPane, withTree } from "./panel.ts"
import type { PanelContext } from "./panel.ts"
import { node, treeOf } from "./tree.ts"

const tenRows: PanelContext = {
  ...initialPanel,
  tree: treeOf(Array.makeBy(10, (index) => node({ key: `row/${index}`, label: `row ${index}`, detail: "" }))),
  viewport: 4,
}

const moved = (context: PanelContext, offsets: ReadonlyArray<number>) =>
  Array.reduce(offsets, context, (current, offset) => ({ ...current, ...cursorMoved(current, offset) }))

const shown = (context: PanelContext) => {
  const view = panelPane(() => ({ title: "", full: [], summary: [] }))({ context, value: "captured" })

  return { window: view.window.map((row) => row.node.label), cursorInWindow: view.cursorInWindow }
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

const cursorOn = (context: PanelContext, cursor: number): PanelContext => ({
  ...context,
  tree: { ...context.tree, cursor },
  details: deepAt(5),
})

describe("the details cursor of a debug pane", () => {
  test("starts over whenever the selected row changes, and stays whenever it does not", () => {
    const outcomes = Array.flatMap(Array.range(0, 9), (from) =>
      Array.map([-3, -1, 0, 1, 4], (offset) => {
        const before = cursorOn(tenRows, from)
        const after = cursorMoved(before, offset)
        const selectionMoved = after.tree.cursor !== from

        return after.details.line === (selectionMoved ? 0 : 5)
      }),
    )

    expect(Array.every(outcomes, (kept) => kept)).toBe(true)
    expect([cursorMoved(cursorOn(tenRows, 0), -1).details, cursorMoved(cursorOn(tenRows, 3), 1).details]).toEqual([
      deepAt(5),
      { line: 0, top: 0 },
    ])
  })

  test("a new capture keeps it on the same row key, and drops it when the row is gone or another one is selected", () => {
    const selected = cursorOn(tenRows, 4)
    const reordered = treeOf(Array.reverse(selected.tree.roots))

    expect([
      withTree(selected, { ...reordered, cursor: 5 }).details,
      withTree(selected, { ...reordered, cursor: 4 }).details,
      withTree(selected, treeOf([])).details,
    ]).toEqual([deepAt(5), { line: 0, top: 0 }, { line: 0, top: 0 }])
  })
})
