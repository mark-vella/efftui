import { describe, expect, test } from "bun:test"
import * as Array from "effect/Array"
import * as Option from "effect/Option"

import { midEllipsis } from "@efftui/ui/display-text.ts"

import type { FlameNode } from "./FlameGraph.ts"
import * as FlameLayout from "./FlameLayout.ts"

const node = (
  name: string,
  total: number,
  children: ReadonlyArray<FlameNode> = [],
  failed = 0,
  running = 0,
): FlameNode => ({
  name,
  total,
  self: 0,
  count: 2,
  ended: 2 - running,
  endedTotal: total,
  failed,
  lastSeen: 0,
  running,
  children,
})

const root = node("root", 100, [
  node("alpha.service.method", 60, [node("a-one", 40), node("a-two", 20)]),
  node("beta", 30, [node("b-one", 30, [], 1)], 2),
  node("gamma", 9.9, [], 1),
  node("delta", 0.1),
])

const frame: FlameLayout.FlameFrame = { root, zoom: [], width: 20 }

const placement = (box: FlameLayout.FlameBox) => ({ path: box.path, column: box.column, width: box.width })

describe("FlameLayout.boxRows", () => {
  test("rounds each box's edges to cells, so widths add up to the row, and drops a box under one cell", () => {
    expect(Array.map(FlameLayout.boxRows(frame, { first: 0, count: 3 }), (row) => Array.map(row, placement))).toEqual([
      [{ path: [], column: 0, width: 20 }],
      [
        { path: ["alpha.service.method"], column: 0, width: 12 },
        { path: ["beta"], column: 12, width: 6 },
        { path: ["gamma"], column: 18, width: 2 },
      ],
      [
        { path: ["alpha.service.method", "a-one"], column: 0, width: 8 },
        { path: ["alpha.service.method", "a-two"], column: 8, width: 4 },
        { path: ["beta", "b-one"], column: 12, width: 6 },
      ],
    ])
  })

  test("lays out only the rows of the window", () => {
    expect(Array.map(FlameLayout.boxRows(frame, { first: 2, count: 5 }), (row) => row.length)).toEqual([3, 0, 0, 0, 0])
  })

  test("a zoomed box fills the width under its ancestors, and its siblings are gone", () => {
    expect(
      Array.map(FlameLayout.boxRows({ ...frame, zoom: ["beta"] }, { first: 0, count: 3 }), (row) =>
        Array.map(row, (box) => ({ ...placement(box), aboveZoom: box.aboveZoom })),
      ),
    ).toEqual([
      [{ path: [], column: 0, width: 20, aboveZoom: true }],
      [{ path: ["beta"], column: 0, width: 20, aboveZoom: false }],
      [{ path: ["beta", "b-one"], column: 0, width: 20, aboveZoom: false }],
    ])
  })
})

describe("FlameLayout labels", () => {
  test("a long name keeps its start and end around an ellipsis, slightly more of the start", () => {
    expect([
      midEllipsis("alpha.service.method", 11),
      midEllipsis("alpha.service.method", 8),
      midEllipsis("beta", 8),
    ]).toEqual(["alpha…ethod", "alph…hod", "beta"])
  })

  test("a box reads name · total when that fits, keeps + for a running call, and falls back to its name", () => {
    expect([
      FlameLayout.boxLabel(node("Payment.authorize", 4_222_400_000), 30),
      FlameLayout.boxLabel(node("Products.fetch", 2_500_000, [], 0, 1), 24),
      FlameLayout.boxLabel(node("Products.fetch", 2_500_000, [], 0, 1), 10),
      FlameLayout.boxLabel(node("Inventory.reserve", 1_000_000), 12),
      FlameLayout.boxLabel(node("beta", 1), 2),
    ]).toEqual(["Payment.authorize · 4.22s     ", "Products.fetch · 2.50ms+", "Prod…etch+", "Invent…serve", "be"])
  })

  test("the top two depths are frame boxes with ▌ before a box where any call failed, deeper failures are tinted, and the selection stands apart", () => {
    const [top, middle, bottom] = FlameLayout.boxRows(frame, { first: 0, count: 3 })

    expect([
      FlameLayout.paintRow(top ?? [], 20, ["gamma"]),
      FlameLayout.paintRow(middle ?? [], 20, ["alpha.service.method"]),
      FlameLayout.paintRow(bottom ?? [], 20, []),
    ]).toEqual([
      [
        { text: "root · 100ns       ", fill: "frame", ink: "text" },
        { text: " ", fill: "gap", ink: "text" },
      ],
      [
        { text: "alpha…ethod", fill: "selected", ink: "text" },
        { text: " ", fill: "gap", ink: "text" },
        { text: "▌", fill: "frame", ink: "error" },
        { text: "beta", fill: "frame", ink: "text" },
        { text: " ", fill: "gap", ink: "text" },
        { text: "▌", fill: "frame", ink: "error" },
        { text: " ", fill: "gap", ink: "text" },
      ],
      [
        { text: "a-one  ", fill: "box", ink: "text" },
        { text: " ", fill: "gap", ink: "text" },
        { text: "a…o", fill: "box", ink: "text" },
        { text: " ", fill: "gap", ink: "text" },
        { text: "b-one", fill: "failed", ink: "text" },
        { text: " ", fill: "gap", ink: "text" },
        { text: "  ", fill: "gap", ink: "text" },
      ],
    ])
  })

  test("a failed frame box of one or two cells still shows ▌, beside a successful one that does not", () => {
    const crowded = node("root", 10, [node("ok", 6), node("two", 2, [], 1), node("one", 1, [], 1), node("fine", 1)])

    const [, roots] = FlameLayout.boxRows({ root: crowded, zoom: [], width: 10 }, { first: 0, count: 2 })

    expect([FlameLayout.paintRow(roots ?? [], 10, []), FlameLayout.paintRow(roots ?? [], 10, ["one"])]).toEqual([
      [
        { text: "ok   ", fill: "frame", ink: "text" },
        { text: " ", fill: "gap", ink: "text" },
        { text: "▌", fill: "frame", ink: "error" },
        { text: " ", fill: "gap", ink: "text" },
        { text: "▌", fill: "frame", ink: "error" },
        { text: " ", fill: "frame", ink: "text" },
      ],
      [
        { text: "ok   ", fill: "frame", ink: "text" },
        { text: " ", fill: "gap", ink: "text" },
        { text: "▌", fill: "frame", ink: "error" },
        { text: " ", fill: "gap", ink: "text" },
        { text: "▌", fill: "selected", ink: "error" },
        { text: " ", fill: "frame", ink: "text" },
      ],
    ])
  })

  test("a box of one cell is a filled cell", () => {
    const narrow = node("root", 4, [
      node("a", 2, [node("leaf", 2)]),
      node("b", 1, [node("leaf", 1)]),
      node("c", 1, [node("leaf", 1)]),
    ])

    const [, , leaves] = FlameLayout.boxRows({ root: narrow, zoom: [], width: 4 }, { first: 0, count: 3 })

    expect(FlameLayout.paintRow(leaves ?? [], 4, [])).toEqual([
      { text: "l", fill: "box", ink: "text" },
      { text: " ", fill: "gap", ink: "text" },
      { text: " ", fill: "box", ink: "text" },
      { text: " ", fill: "box", ink: "text" },
    ])
  })
})

describe("FlameLayout navigation", () => {
  test("j goes to the widest child, k to the parent, and the root has no parent", () => {
    expect([
      FlameLayout.widestChild(frame, []),
      FlameLayout.widestChild(frame, ["alpha.service.method"]),
      FlameLayout.widestChild(frame, ["gamma"]),
    ]).toEqual([Option.some(["alpha.service.method"]), Option.some(["alpha.service.method", "a-one"]), Option.none()])
    expect([FlameLayout.parentOf(["beta", "b-one"]), FlameLayout.parentOf([])]).toEqual([
      Option.some(["beta"]),
      Option.none(),
    ])
  })

  test("h and l step along the row across parents, and stop at either end", () => {
    expect([
      FlameLayout.rowNeighbor(frame, ["alpha.service.method", "a-two"], 1),
      FlameLayout.rowNeighbor(frame, ["beta", "b-one"], -1),
      FlameLayout.rowNeighbor(frame, ["gamma"], 1),
      FlameLayout.rowNeighbor(frame, ["alpha.service.method"], -1),
    ]).toEqual([
      Option.some(["beta", "b-one"]),
      Option.some(["alpha.service.method", "a-two"]),
      Option.none(),
      Option.none(),
    ])
  })
})
