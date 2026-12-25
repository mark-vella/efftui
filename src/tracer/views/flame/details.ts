import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"

import { CommandMap } from "@efftui/keymap/keybind.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { TraceScope } from "@efftui/tracer/TraceScope.ts"
import { shortDuration } from "@efftui/tracer/span-text.ts"
import * as Details from "@efftui/ui/details.ts"
import * as DisplayText from "@efftui/ui/display-text.ts"

import * as FlameGraph from "./FlameGraph.ts"

type Column = {
  readonly heading: string
  readonly cells: number
  readonly value: (node: FlameGraph.FlameNode) => string
}

const fewestNameCells = 14

const runningMark = (node: FlameGraph.FlameNode) => (FlameGraph.hasUnendedTime(node) ? "+" : "")

const timeText = (nanos: number) => shortDuration(Number.round(nanos, 0))

const totalText = (node: FlameGraph.FlameNode) => `${timeText(node.total)}${runningMark(node)}`

const meanOfEnded = (node: FlameGraph.FlameNode) =>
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

const tableLine = (
  name: string,
  row: { readonly cells: ReadonlyArray<string>; readonly shown: ReadonlyArray<Column>; readonly columns: number },
) => {
  const nameCells = Number.max(row.columns - Number.sumAll(Array.map(row.shown, (column) => column.cells)), 0)

  return `${DisplayText.padEndToCells(DisplayText.endEllipsis(name, nameCells - 1), nameCells)}${Function.pipe(
    row.shown,
    Array.zipWith(row.cells, (column, text) => DisplayText.padStartToCells(text, column.cells)),
    Array.join(""),
  )}`
}

const hasUnendedCalls = (node: FlameGraph.FlameNode) => node.ended < node.count

const populationNote = (node: FlameGraph.FlameNode, shown: ReadonlyArray<Column>) =>
  Array.some(shown, (column) => column.heading === "Average") && Array.some(node.children, hasUnendedCalls)
    ? [Details.text("average counts ended calls only", "muted")]
    : []

const childLines = (node: FlameGraph.FlameNode, columns: number) => {
  const shown = shownColumns(columns)
  const selfCells = Array.map(shown, (column) => (column.heading === "Total" ? timeText(node.self) : ""))

  return [
    Details.text(
      tableLine("Inside this path", { cells: Array.map(shown, (column) => column.heading), shown, columns }),
      "muted",
    ),
    ...Array.map(node.children, (child) =>
      Details.text(
        tableLine(child.name, { cells: Array.map(shown, (column) => column.value(child)), shown, columns }),
        child.failed > 0 ? "error" : "text",
      ),
    ),
    Details.text(tableLine("(self) time not covered by a child", { cells: selfCells, shown, columns }), "muted"),
    ...populationNote(node, shown),
    ...(FlameGraph.isConcurrent(node) ? [Details.text("child calls overlap in time", "muted")] : []),
  ]
}

const pathText = (root: FlameGraph.FlameNode, path: FlameGraph.NamePath) =>
  Array.isReadonlyArrayEmpty(path) ? root.name : Array.join(path, " / ")

const callNoun = (scope: TraceScope, path: FlameGraph.NamePath) =>
  TraceScope.match(scope, {
    AllTraces: () => (Array.isReadonlyArrayEmpty(path) ? "trace" : "call"),
    Trace: () => "call",
  })

const externalText = (node: FlameGraph.FlameNode) => {
  const external = node.count - node.ended - node.running - node.lastSeen

  return external > 0 ? [`${external} external`] : []
}

const countsLine = (scope: TraceScope, node: FlameGraph.FlameNode, path: FlameGraph.NamePath) =>
  Details.text(
    Array.join(
      [
        DisplayText.plural(node.count, callNoun(scope, path)),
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

const averageText = (node: FlameGraph.FlameNode) =>
  Option.match(meanOfEnded(node), {
    onNone: () => "none ended yet",
    onSome: (mean) =>
      node.ended === node.count ? `average ${timeText(mean)}` : `mean of ${node.ended} ended ${timeText(mean)}`,
  })

const parentNode = (root: FlameGraph.FlameNode, path: FlameGraph.NamePath) =>
  Array.isReadonlyArrayNonEmpty(path) ? FlameGraph.nodeAt(root, Array.initNonEmpty(path)) : Option.none()

const shareText = (
  root: FlameGraph.FlameNode,
  selected: { readonly node: FlameGraph.FlameNode; readonly path: FlameGraph.NamePath },
) =>
  Option.match(parentNode(root, selected.path), {
    onNone: () => [],
    onSome: (parent) => {
      const space = FlameGraph.childSpace(parent)
      const share = space > 0 ? Number.round((selected.node.total / space) * 100, 1) : 0

      return [`${share}% of ${FlameGraph.isConcurrent(parent) ? "parent's child time" : "parent"}`]
    },
  })

const timeLine = (
  root: FlameGraph.FlameNode,
  selected: { readonly node: FlameGraph.FlameNode; readonly path: FlameGraph.NamePath },
) =>
  Details.text(
    Array.join(
      [
        `self ${timeText(selected.node.self)}`,
        averageText(selected.node),
        ...shareText(root, { node: selected.node, path: selected.path }),
      ],
      " · ",
    ),
  )

const scopeLines = (tree: SpanTree.SpanTree, scope: TraceScope) => [
  Details.text("aggregated by span-name path", "muted"),
  ...TraceScope.match(scope, {
    AllTraces: () => [
      Details.text(`over ${DisplayText.plural(tree.roots.length, "trace")}`, "muted"),
      Details.text("no one trace ID or attribute set", "muted"),
    ],
    Trace: (trace) => [
      Details.text(
        `in trace ${SpanTree.find(tree, trace.rootId).pipe(
          Option.map(SpanTree.label),
          Option.getOrElse(() => trace.rootId),
        )}`,
        "muted",
      ),
      Details.text("no one span ID or attribute set", "muted"),
    ],
  }),
]

const insideText = (node: FlameGraph.FlameNode) =>
  Array.join(
    [...Array.map(node.children, (child) => `${child.name} ${child.count}`), `self ${timeText(node.self)}`],
    " · ",
  )

export const flameDetails: {
  (
    scope: TraceScope,
    root: FlameGraph.FlameNode,
    path: FlameGraph.NamePath,
    columns: number,
  ): (tree: SpanTree.SpanTree) => Details.DetailsView
  (
    tree: SpanTree.SpanTree,
    scope: TraceScope,
    root: FlameGraph.FlameNode,
    path: FlameGraph.NamePath,
    columns: number,
  ): Details.DetailsView
} = Function.dual(
  5,
  (
    tree: SpanTree.SpanTree,
    scope: TraceScope,
    root: FlameGraph.FlameNode,
    path: FlameGraph.NamePath,
    columns: number,
  ): Details.DetailsView => {
    const title = "Selected path · aggregate"

    return Option.match(FlameGraph.nodeAt(root, path), {
      onNone: () => ({
        title,
        full: [Details.text("No path selected.", "muted")],
        summary: [{ line: Details.text("No path selected.", "muted"), rank: 0 }],
      }),
      onSome: (node) => {
        const counts = countsLine(scope, node, path)
        const time = timeLine(root, { node, path })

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
                text: DisplayText.plural(node.children.length, "child path"),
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
