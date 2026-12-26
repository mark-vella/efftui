import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"

import { shortDuration } from "@efftui/tracer/span-text.ts"
import * as DisplayText from "@efftui/ui/display-text.ts"

import * as FlameGraph from "./FlameGraph.ts"

export type FlameBox = {
  readonly path: FlameGraph.NamePath
  readonly node: FlameGraph.FlameNode
  readonly depth: number
  readonly column: number
  readonly width: number
  readonly aboveZoom: boolean
}

export type FlameFrame = {
  readonly root: FlameGraph.FlameNode
  readonly zoom: FlameGraph.NamePath
  readonly width: number
}

export type RowWindow = {
  readonly first: number
  readonly count: number
}

export type BoxFill = "frame" | "box" | "failed" | "selected" | "aboveZoom" | "gap"

export type FlameRun = {
  readonly text: string
  readonly fill: BoxFill
  readonly ink: "text" | "error"
}

const framedDepths = 2

const failedMark = "▌"

export const boxRows: {
  (window: RowWindow): (frame: FlameFrame) => ReadonlyArray<ReadonlyArray<FlameBox>>
  (frame: FlameFrame, window: RowWindow): ReadonlyArray<ReadonlyArray<FlameBox>>
} = Function.dual(2, (frame: FlameFrame, window: RowWindow): ReadonlyArray<ReadonlyArray<FlameBox>> => {
  const rows = Array.makeBy(Number.max(window.count, 0), (): Array<FlameBox> => [])
  const afterLastRow = window.first + window.count

  const visit = (
    node: FlameGraph.FlameNode,
    at: { readonly path: FlameGraph.NamePath; readonly left: number; readonly right: number },
  ) => {
    const column = Number.round(at.left, 0)
    const width = Number.round(at.right, 0) - column
    const depth = at.path.length

    if (width < 1 || depth >= afterLastRow) {
      return
    }

    const aboveZoom = depth < frame.zoom.length

    if (depth >= window.first) {
      rows[depth - window.first]?.push({ path: at.path, node, depth, column, width, aboveZoom })
    }

    if (aboveZoom) {
      Array.get(frame.zoom, depth).pipe(
        Option.flatMap((name) => FlameGraph.childNamed(node, name)),
        Option.map((child) => visit(child, { path: [...at.path, child.name], left: at.left, right: at.right })),
      )

      return
    }

    const space = FlameGraph.childSpace(node)

    if (space <= 0) {
      return
    }

    const scale = (at.right - at.left) / space

    Array.reduce(node.children, at.left, (start, child) => {
      const end = start + child.total * scale

      visit(child, { path: [...at.path, child.name], left: start, right: end })

      return end
    })
  }

  visit(frame.root, { path: [], left: 0, right: frame.width })

  return rows
})

const rowOf = (frame: FlameFrame, depth: number) => Array.flatten(boxRows(frame, { first: depth, count: 1 }))

export const boxLabel: {
  (cells: number): (node: FlameGraph.FlameNode) => string
  (node: FlameGraph.FlameNode, cells: number): string
} = Function.dual(2, (node: FlameGraph.FlameNode, cells: number): string => {
  const name = DisplayText.displayText(node.name)
  const running = FlameGraph.hasUnendedTime(node) ? "+" : ""
  const full = `${name} · ${shortDuration(node.total)}${running}`

  if (DisplayText.cellWidth(full) <= cells) {
    return DisplayText.padEndToCells(full, cells)
  }

  if (cells < 3) {
    return DisplayText.padEndToCells(DisplayText.takeCells(name, cells), cells)
  }

  return DisplayText.padEndToCells(`${DisplayText.midEllipsis(name, cells - running.length)}${running}`, cells)
})

const fillOf = (box: FlameBox, selected: FlameGraph.NamePath): BoxFill => {
  if (FlameGraph.samePath(box.path, selected)) {
    return "selected"
  }

  if (box.aboveZoom) {
    return "aboveZoom"
  }

  if (box.depth < framedDepths) {
    return "frame"
  }

  return box.node.failed > 0 ? "failed" : "box"
}

const gap = (cells: number): ReadonlyArray<FlameRun> =>
  cells > 0 ? [{ text: " ".repeat(cells), fill: "gap", ink: "text" }] : []

const boxRuns = (box: FlameBox, selected: FlameGraph.NamePath): ReadonlyArray<FlameRun> => {
  const fill = fillOf(box, selected)
  const marked = box.depth < framedDepths && box.node.failed > 0
  const mark: ReadonlyArray<FlameRun> = marked ? [{ text: failedMark, fill, ink: "error" }] : []

  if (box.width === 1) {
    return marked ? mark : [{ text: " ", fill, ink: "text" }]
  }

  const labelCells = box.width - 1 - mark.length

  const label: ReadonlyArray<FlameRun> =
    labelCells > 0 ? [{ text: boxLabel(box.node, labelCells), fill, ink: "text" }] : []

  return [...mark, ...label, ...gap(1)]
}

const endOf = (box: FlameBox) => box.column + box.width

const startAfter = (boxes: ReadonlyArray<FlameBox>, index: number) =>
  Function.pipe(boxes, Array.get(index - 1), Option.match({ onNone: () => 0, onSome: endOf }))

export const paintRow: {
  (width: number, selected: FlameGraph.NamePath): (boxes: ReadonlyArray<FlameBox>) => ReadonlyArray<FlameRun>
  (boxes: ReadonlyArray<FlameBox>, width: number, selected: FlameGraph.NamePath): ReadonlyArray<FlameRun>
} = Function.dual(
  3,
  (boxes: ReadonlyArray<FlameBox>, width: number, selected: FlameGraph.NamePath): ReadonlyArray<FlameRun> => [
    ...Array.flatMap(boxes, (box, index) => [...gap(box.column - startAfter(boxes, index)), ...boxRuns(box, selected)]),
    ...gap(width - startAfter(boxes, boxes.length)),
  ],
)

export const widestChild: {
  (selected: FlameGraph.NamePath): (frame: FlameFrame) => Option.Option<FlameGraph.NamePath>
  (frame: FlameFrame, selected: FlameGraph.NamePath): Option.Option<FlameGraph.NamePath>
} = Function.dual(2, (frame: FlameFrame, selected: FlameGraph.NamePath): Option.Option<FlameGraph.NamePath> =>
  Array.reduce(rowOf(frame, selected.length + 1), Option.none<FlameBox>(), (maybeWidest, box) =>
    FlameGraph.startsWith(box.path, selected) &&
    Option.match(maybeWidest, { onNone: () => true, onSome: (found) => box.width > found.width })
      ? Option.some(box)
      : maybeWidest,
  ).pipe(Option.map((box) => box.path)),
)

export const parentOf = (selected: FlameGraph.NamePath): Option.Option<FlameGraph.NamePath> =>
  Array.isReadonlyArrayNonEmpty(selected) ? Option.some(Array.initNonEmpty(selected)) : Option.none()

export const rowNeighbor: {
  (selected: FlameGraph.NamePath, step: -1 | 1): (frame: FlameFrame) => Option.Option<FlameGraph.NamePath>
  (frame: FlameFrame, selected: FlameGraph.NamePath, step: -1 | 1): Option.Option<FlameGraph.NamePath>
} = Function.dual(
  3,
  (frame: FlameFrame, selected: FlameGraph.NamePath, step: -1 | 1): Option.Option<FlameGraph.NamePath> => {
    const row = rowOf(frame, selected.length)

    return Array.findFirstIndex(row, (box) => FlameGraph.samePath(box.path, selected)).pipe(
      Option.flatMap((index) => Array.get(row, index + step)),
      Option.map((box) => box.path),
    )
  },
)
