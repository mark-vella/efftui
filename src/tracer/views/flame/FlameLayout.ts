import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"

import { shortDuration } from "@efftui/tracer/span-text.ts"
import { cellWidth, displayText, midEllipsis, padEndToCells, takeCells } from "@efftui/ui/display-text.ts"

import { childNamed, childSpace, hasUnendedTime, samePath, startsWith } from "./FlameGraph.ts"
import type { FlameNode, NamePath } from "./FlameGraph.ts"

export type FlameBox = {
  readonly path: NamePath
  readonly node: FlameNode
  readonly depth: number
  readonly column: number
  readonly width: number
  readonly aboveZoom: boolean
}

export type FlameFrame = {
  readonly root: FlameNode
  readonly zoom: NamePath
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

  const visit = (node: FlameNode, path: NamePath, left: number, right: number) => {
    const column = Number.round(left, 0)
    const width = Number.round(right, 0) - column
    const depth = path.length

    if (width < 1 || depth >= afterLastRow) {
      return
    }

    const aboveZoom = depth < frame.zoom.length

    if (depth >= window.first) {
      rows[depth - window.first]?.push({ path, node, depth, column, width, aboveZoom })
    }

    if (aboveZoom) {
      Array.get(frame.zoom, depth).pipe(
        Option.flatMap((name) => childNamed(node, name)),
        Option.map((child) => visit(child, [...path, child.name], left, right)),
      )

      return
    }

    const space = childSpace(node)

    if (space <= 0) {
      return
    }

    const scale = (right - left) / space

    Array.reduce(node.children, left, (start, child) => {
      const end = start + child.total * scale

      visit(child, [...path, child.name], start, end)

      return end
    })
  }

  visit(frame.root, [], 0, frame.width)

  return rows
})

const rowOf = (frame: FlameFrame, depth: number) => Array.flatten(boxRows(frame, { first: depth, count: 1 }))

export const boxLabel: {
  (cells: number): (node: FlameNode) => string
  (node: FlameNode, cells: number): string
} = Function.dual(2, (node: FlameNode, cells: number): string => {
  const name = displayText(node.name)
  const running = hasUnendedTime(node) ? "+" : ""
  const full = `${name} · ${shortDuration(node.total)}${running}`

  if (cellWidth(full) <= cells) {
    return padEndToCells(full, cells)
  }

  if (cells < 3) {
    return padEndToCells(takeCells(name, cells), cells)
  }

  return padEndToCells(`${midEllipsis(name, cells - running.length)}${running}`, cells)
})

const fillOf = (box: FlameBox, selected: NamePath): BoxFill => {
  if (samePath(box.path, selected)) {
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

const boxRuns = (box: FlameBox, selected: NamePath): ReadonlyArray<FlameRun> => {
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
  Option.match(Array.get(boxes, index - 1), { onNone: () => 0, onSome: endOf })

export const paintRow: {
  (width: number, selected: NamePath): (boxes: ReadonlyArray<FlameBox>) => ReadonlyArray<FlameRun>
  (boxes: ReadonlyArray<FlameBox>, width: number, selected: NamePath): ReadonlyArray<FlameRun>
} = Function.dual(3, (boxes: ReadonlyArray<FlameBox>, width: number, selected: NamePath): ReadonlyArray<FlameRun> => [
  ...Array.flatMap(boxes, (box, index) => [...gap(box.column - startAfter(boxes, index)), ...boxRuns(box, selected)]),
  ...gap(width - startAfter(boxes, boxes.length)),
])

export const widestChild: {
  (selected: NamePath): (frame: FlameFrame) => Option.Option<NamePath>
  (frame: FlameFrame, selected: NamePath): Option.Option<NamePath>
} = Function.dual(2, (frame: FlameFrame, selected: NamePath): Option.Option<NamePath> =>
  Array.reduce(rowOf(frame, selected.length + 1), Option.none<FlameBox>(), (widest, box) =>
    startsWith(box.path, selected) &&
    Option.match(widest, { onNone: () => true, onSome: (found) => box.width > found.width })
      ? Option.some(box)
      : widest,
  ).pipe(Option.map((box) => box.path)),
)

export const parentOf = (selected: NamePath): Option.Option<NamePath> =>
  Array.isReadonlyArrayNonEmpty(selected) ? Option.some(Array.initNonEmpty(selected)) : Option.none()

export const rowNeighbor: {
  (selected: NamePath, step: -1 | 1): (frame: FlameFrame) => Option.Option<NamePath>
  (frame: FlameFrame, selected: NamePath, step: -1 | 1): Option.Option<NamePath>
} = Function.dual(3, (frame: FlameFrame, selected: NamePath, step: -1 | 1): Option.Option<NamePath> => {
  const row = rowOf(frame, selected.length)

  return Array.findFirstIndex(row, (box) => samePath(box.path, selected)).pipe(
    Option.flatMap((index) => Array.get(row, index + step)),
    Option.map((box) => box.path),
  )
})
