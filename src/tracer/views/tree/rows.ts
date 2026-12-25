import * as Array from "effect/Array"
import * as Function from "effect/Function"
import type * as HashSet from "effect/HashSet"
import * as Option from "effect/Option"

import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import type { Expansion } from "@efftui/tracer/span-text.ts"
import * as DisplayText from "@efftui/ui/display-text.ts"

export type TracerRow = {
  readonly spanId: string
  readonly depth: number
  readonly label: DisplayText.DisplayText
  readonly expansion: Expansion
  readonly status: SpanTree.SpanStatus
}

const expansionOf = (row: SpanTree.VisibleSpan): Expansion => {
  if (!row.hasChildren) {
    return "leaf"
  }

  return row.isExpanded ? "expanded" : "collapsed"
}

const rowOf = (visible: SpanTree.VisibleSpan): TracerRow => ({
  spanId: visible.node.spanId,
  depth: visible.depth,
  label: DisplayText.displayText(SpanTree.label(visible.node)),
  expansion: expansionOf(visible),
  status: SpanTree.status(visible.node),
})

export const tracerRows: {
  (expanded: HashSet.HashSet<string>): (tree: SpanTree.SpanTree) => ReadonlyArray<TracerRow>
  (tree: SpanTree.SpanTree, expanded: HashSet.HashSet<string>): ReadonlyArray<TracerRow>
} = Function.dual(2, (tree: SpanTree.SpanTree, expanded: HashSet.HashSet<string>): ReadonlyArray<TracerRow> =>
  Array.map(SpanTree.visibleRows(tree, expanded), rowOf),
)

const summaryForms = (counts: SpanTree.SpanCounts): Array.NonEmptyReadonlyArray<ReadonlyArray<string>> => {
  const totals = [
    DisplayText.plural(counts.traces, "trace"),
    DisplayText.plural(counts.reported, "span"),
    `${counts.failed} failed`,
    `${counts.running} running`,
  ]

  const lastSeen = (words: string) => (counts.lastSeen > 0 ? [`${counts.lastSeen} ${words}`] : [])

  return [
    ["all clients", ...totals, ...lastSeen("last seen running")],
    ["all clients", ...totals, ...lastSeen("last seen")],
    [...totals, ...lastSeen("last seen")],
  ]
}

export const summaryLine: {
  (columns: number): (counts: SpanTree.SpanCounts) => DisplayText.DisplayText
  (counts: SpanTree.SpanCounts, columns: number): DisplayText.DisplayText
} = Function.dual(2, (counts: SpanTree.SpanCounts, columns: number): DisplayText.DisplayText => {
  const forms = Array.map(summaryForms(counts), (segments) => Array.join(segments, " · "))

  return Function.pipe(
    forms,
    Array.findFirst((form) => DisplayText.cellWidth(form) <= columns),
    Option.match({
      onNone: () => DisplayText.tokenEllipsis(Array.lastNonEmpty(forms), columns),
      onSome: DisplayText.displayText,
    }),
  )
})
