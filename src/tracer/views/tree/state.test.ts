import { expect, test } from "bun:test"
import * as Array from "effect/Array"

import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import * as Fixtures from "@efftui/tracer/fixtures.ts"

import * as State from "./state.ts"

const twoRoots = Array.reduce(
  [Fixtures.span({ spanId: "older", name: "older" }), Fixtures.span({ spanId: "newer", name: "newer" })],
  SpanTree.empty,
  Fixtures.ingestReported,
)

test("moving either cursor, resizing and drawing read the row list a tree change built, and never build it again", () => {
  const arrived = State.treeChanged(State.initialState, twoRoots, 0n)
  const resized = State.bodyResized(arrived, { columns: 80, rows: 24 })
  const moved = State.cursorMoved(resized, 1)
  const inDetails = State.detailsMoved(moved, 1)

  expect(State.rowsOf(arrived)).toHaveLength(2)

  for (const state of [resized, moved, inDetails]) {
    expect(State.rowsOf(state)).toBe(State.rowsOf(arrived))
  }
})
