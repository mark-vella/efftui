import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"

import { CommandMap } from "@efftui/keymap/keybind.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { TraceScope } from "@efftui/tracer/TraceScope.ts"
import { shortDuration } from "@efftui/tracer/span-text.ts"
import * as Details from "@efftui/ui/details.ts"
import { endEllipsis, padEndToCells, padStartToCells, plural } from "@efftui/ui/display-text.ts"

import { childSpace, hasUnendedTime, isConcurrent, nodeAt } from "./FlameGraph.ts"
import type { FlameNode, NamePath } from "./FlameGraph.ts"

type Column = {
  readonly heading: string
  readonly cells: number
  readonly value: (node: FlameNode) => string
}

const fewestNameCells = 14

const runningMark = (node: FlameNode) => (hasUnendedTime(node) ? "+" : "")

const timeText = (nanos: number) => shortDuration(Number.round(nanos, 0))

const totalText = (node: FlameNode) => `${timeText(node.total)}${runningMark(node)}`

const meanOfEnded = (node: FlameNode) =>
  node.ended === 0 ? Option.none<number>() : Option.some(node.endedTotal / node.ended)

const tableColumns: ReadonlyArray<Column> = [
  { heading: "Calls", cells: 7, value: (node) => `${node.count}` },
  { heading: "Total", cells: 10, value: totalText },
  {
    heading: "Average",
    cells: 10,
    value: (node) => Option.match(meanOfEnded(node), { onNone: () => "–", onSome: timeText }),
  },
  { heading: "Failed", cells: 7, value: (node) => `${node.failed}` },
  { heading: "Running", cells: 8, value: (node) => `${node.running}` },
]

const shownColumns = (columns: number) =>
  Array.reduce(tableColumns, Array.empty<Column>(), (shown: ReadonlyArray<Column>, column) =>
    fewestNameCells + Number.sumAll([...Array.map(shown, (taken) => taken.cells), column.cells]) <= columns
      ? [...shown, column]
      : shown,
  )

const tableLine = (name: string, cells: ReadonlyArray<string>, shown: ReadonlyArray<Column>, columns: number) => {
  const nameCells = Number.max(columns - Number.sumAll(Array.map(shown, (column) => column.cells)), 0)

  return `${padEndToCells(endEllipsis(name, nameCells - 1), nameCells)}${Array.join(
    Array.zipWith(shown, cells, (column, text) => padStartToCells(text, column.cells)),
    "",
  )}`
}

const hasUnendedCalls = (node: FlameNode) => node.ended < node.count

const populationNote = (node: FlameNode, shown: ReadonlyArray<Column>) =>
  Array.some(shown, (column) => column.heading === "Average") && Array.some(node.children, hasUnendedCalls)
    ? [Details.text("average counts ended calls only", "muted")]
    : []

const childLines = (node: FlameNode, columns: number) => {
  const shown = shownColumns(columns)
  const selfCells = Array.map(shown, (column) => (column.heading === "Total" ? timeText(node.self) : ""))

  return [
    Details.text(
      tableLine(
        "Inside this path",
        Array.map(shown, (column) => column.heading),
        shown,
        columns,
      ),
      "muted",
    ),
    ...Array.map(node.children, (child) =>
      Details.text(
        tableLine(
          child.name,
          Array.map(shown, (column) => column.value(child)),
          shown,
          columns,
        ),
        child.failed > 0 ? "error" : "text",
      ),
    ),
    Details.text(tableLine("(self) time not covered by a child", selfCells, shown, columns), "muted"),
    ...populationNote(node, shown),
    ...(isConcurrent(node) ? [Details.text("child calls overlap in time", "muted")] : []),
  ]
}

const pathText = (root: FlameNode, path: NamePath) =>
  Array.isReadonlyArrayEmpty(path) ? root.name : Array.join(path, " / ")

const callNoun = (scope: TraceScope, path: NamePath) =>
  TraceScope.match(scope, {
    AllTraces: () => (Array.isReadonlyArrayEmpty(path) ? "trace" : "call"),
    Trace: () => "call",
  })

const externalText = (node: FlameNode) => {
  const external = node.count - node.ended - node.running - node.lastSeen

  return external > 0 ? [`${external} external`] : []
}

const countsLine = (scope: TraceScope, node: FlameNode, path: NamePath) =>
  Details.text(
    Array.join(
      [
        plural(node.count, callNoun(scope, path)),
        `${node.failed} failed`,
        `${node.running} running`,
        ...(node.lastSeen > 0 ? [`${node.lastSeen} last seen running`] : []),
        ...externalText(node),
        `total ${totalText(node)}`,
      ],
      " · ",
    ),
    node.failed > 0 ? "error" : "text",
  )

const averageText = (node: FlameNode) =>
  Option.match(meanOfEnded(node), {
    onNone: () => "none ended yet",
    onSome: (mean) =>
      node.ended === node.count ? `average ${timeText(mean)}` : `mean of ${node.ended} ended ${timeText(mean)}`,
  })

const parentNode = (root: FlameNode, path: NamePath) =>
  Array.isReadonlyArrayNonEmpty(path) ? nodeAt(root, Array.initNonEmpty(path)) : Option.none()

const shareText = (root: FlameNode, node: FlameNode, path: NamePath) =>
  Option.match(parentNode(root, path), {
    onNone: () => [],
    onSome: (parent) => {
      const space = childSpace(parent)
      const share = space > 0 ? Number.round((node.total / space) * 100, 1) : 0

      return [`${share}% of ${isConcurrent(parent) ? "parent's child time" : "parent"}`]
    },
  })

const timeLine = (root: FlameNode, node: FlameNode, path: NamePath) =>
  Details.text(Array.join([`self ${timeText(node.self)}`, averageText(node), ...shareText(root, node, path)], " · "))

const scopeLines = (tree: SpanTree.SpanTree, scope: TraceScope) => [
  Details.text("aggregated by span-name path", "muted"),
  ...TraceScope.match(scope, {
    AllTraces: () => [
      Details.text(`over ${plural(tree.roots.length, "trace")}`, "muted"),
      Details.text("no one trace ID or attribute set", "muted"),
    ],
    Trace: ({ rootId }) => [
      Details.text(
        `in trace ${SpanTree.find(tree, rootId).pipe(
          Option.map(SpanTree.label),
          Option.getOrElse(() => rootId),
        )}`,
        "muted",
      ),
      Details.text("no one span ID or attribute set", "muted"),
    ],
  }),
]

const insideText = (node: FlameNode) =>
  Array.join(
    [...Array.map(node.children, (child) => `${child.name} ${child.count}`), `self ${timeText(node.self)}`],
    " · ",
  )

export const flameDetails: {
  (
    scope: TraceScope,
    root: FlameNode,
    path: NamePath,
    columns: number,
  ): (tree: SpanTree.SpanTree) => Details.DetailsView
  (tree: SpanTree.SpanTree, scope: TraceScope, root: FlameNode, path: NamePath, columns: number): Details.DetailsView
} = Function.dual(
  5,
  (
    tree: SpanTree.SpanTree,
    scope: TraceScope,
    root: FlameNode,
    path: NamePath,
    columns: number,
  ): Details.DetailsView => {
    const title = "Selected path · aggregate"

    return Option.match(nodeAt(root, path), {
      onNone: () => ({
        title,
        full: [Details.text("No path selected.", "muted")],
        summary: [{ line: Details.text("No path selected.", "muted"), rank: 0 }],
      }),
      onSome: (node) => {
        const counts = countsLine(scope, node, path)
        const time = timeLine(root, node, path)

        return {
          title,
          full: [
            Details.title(pathText(root, path)),
            counts,
            time,
            ...scopeLines(tree, scope),
            Details.blank,
            ...childLines(node, columns),
          ],
          summary: [
            { line: Details.title(pathText(root, path)), rank: 0 },
            { line: counts, rank: 1 },
            { line: time, rank: 2 },
            { line: Details.text(`inside: ${insideText(node)}`, "muted"), rank: 3 },
            {
              line: Details.DetailLine.Hint({
                text: plural(node.children.length, "child path"),
                command: CommandMap.pane_next,
                action: "details",
              }),
              rank: 4,
            },
          ],
        }
      },
    })
  },
)
