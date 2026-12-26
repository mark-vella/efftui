import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"

import * as DebugDetails from "@efftui/debug/details.ts"
import { panelPane } from "@efftui/debug/panel.ts"
import type { DetailsOf } from "@efftui/debug/panel.ts"
import { knownChildren, NodeSubject } from "@efftui/debug/tree.ts"
import type { SourceLocation } from "@efftui/editor/SourceLocation.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import * as Details from "@efftui/ui/details.ts"
import { plural } from "@efftui/ui/display-text.ts"

import type { SpanStackContext } from "./machine.ts"

export const spanStackText: DebugDetails.PaneText = {
  title: "Selected frame",
  things: "spans",
  running: "Pause to inspect the spans of the paused fiber.",
  empty: (notice) =>
    DebugDetails.isDefect(notice)
      ? { title: "No open spans", reason: "the spans the dying fiber opened have ended" }
      : { title: "No spans", reason: "the paused fiber is outside any span" },
}

const positionOf = (context: SpanStackContext, key: string) =>
  Function.pipe(
    context.frames,
    Array.findFirstIndex((frame) => frame.key === key),
    Option.match({ onNone: () => "not in the stack", onSome: (index) => `${index + 1} of ${context.frames.length}` }),
  )

const spanIntro = (context: SpanStackContext, key: string) =>
  Array.head(context.frames).pipe(
    Option.filter((innermost) => innermost.key === key),
    Option.match({
      onNone: () => "A span enclosing the one above it.",
      onSome: () =>
        DebugDetails.isDefect(context.facts.notice)
          ? "The innermost span still open at the defect: the spans the dying fiber opened have ended."
          : "The innermost span of the paused fiber.",
    }),
  )

const spanLabels = ["Location", "Span", "Trace", "Attrs", "Frame", "Fiber"]

const externalLabels = ["Span", "Trace", "Frame", "Fiber"]

type SpanIds = { readonly spanId: string; readonly traceId: string }

const idFacts = (facts: ReturnType<typeof DebugDetails.factsFor>, ids: SpanIds) => [
  ...facts.whole("Span", ids.spanId, DebugDetails.copied({ name: "the span ID", text: ids.spanId })),
  ...facts.whole("Trace", ids.traceId, DebugDetails.copied({ name: "the trace ID", text: ids.traceId })),
]

const idsLine = (ids: SpanIds, columns: number) =>
  Details.text(DebugDetails.fittedSegments([`span ${ids.spanId}`, `trace ${ids.traceId}`], columns), "muted")

const spanDetails = (
  context: SpanStackContext,
  path: DebugDetails.SelectedPath,
  span: SpanIds & { readonly location: Option.Option<SourceLocation> },
  columns: number,
): DebugDetails.RowDetails => {
  const { node: frame } = path.root
  const facts = DebugDetails.factsFor(spanLabels, columns)

  const attributes = knownChildren(context.tree, frame).pipe(
    Option.map(Array.map((treeNode) => treeNode.label)),
    Option.getOrElse(() => []),
  )

  return {
    full: [
      Details.title(frame.label, "text", DebugDetails.copied({ name: "the span name", text: frame.label })),
      ...DebugDetails.prose(spanIntro(context, frame.key), columns),
      Details.blank,
      Option.match(span.location, {
        onNone: () => Details.fact("Location", "not recorded", Option.none(), "muted"),
        onSome: (location) => facts.location("Location", location),
      }),
      ...idFacts(facts, span),
      ...facts.whole(
        "Attrs",
        DebugDetails.countedNames(attributes),
        DebugDetails.copied({ name: "the attribute names", text: Array.join(attributes, ", ") }),
      ),
      Details.fact("Frame", positionOf(context, frame.key)),
      DebugDetails.fiberFact(context.facts.current),
      ...Details.group("Actions", [
        ...(Array.isReadonlyArrayNonEmpty(attributes)
          ? [DebugDetails.hint({ text: "Expand", command: CommandMap.tree_toggle })]
          : []),
        ...(Option.isSome(span.location)
          ? [DebugDetails.hint({ text: "Open source", command: CommandMap.location_reveal })]
          : []),
        DebugDetails.hint({ text: "Ignore list", command: CommandMap.span_stack_ignore_list }),
      ]),
    ],
    summary: [
      {
        line: Details.title(
          DebugDetails.fittedSegments([frame.label, DebugDetails.shortLocation(span.location)], columns),
        ),
        rank: 0,
      },
      {
        line: Details.text(
          DebugDetails.fittedSegments(
            [
              `frame ${positionOf(context, frame.key)}`,
              plural(attributes.length, "attribute"),
              DebugDetails.currentFiberText(context.facts.current),
            ],
            columns,
          ),
        ),
        rank: 1,
      },
      { line: idsLine(span, columns), rank: 2 },
    ],
  }
}

const externalDetails = (
  context: SpanStackContext,
  path: DebugDetails.SelectedPath,
  span: SpanIds,
  columns: number,
): DebugDetails.RowDetails => {
  const facts = DebugDetails.factsFor(externalLabels, columns)
  const position = `frame ${positionOf(context, path.root.node.key)}`

  return {
    full: [
      Details.title("external span"),
      ...DebugDetails.prose("A span from another process: only its IDs reached this one.", columns),
      Details.blank,
      ...idFacts(facts, span),
      Details.fact("Frame", positionOf(context, path.root.node.key)),
      DebugDetails.fiberFact(context.facts.current),
    ],
    summary: [
      { line: Details.title("external span · no location"), rank: 0 },
      {
        line: Details.text(
          DebugDetails.fittedSegments([position, DebugDetails.currentFiberText(context.facts.current)], columns),
        ),
        rank: 1,
      },
      { line: idsLine(span, columns), rank: 2 },
    ],
  }
}

const ignoredDetails = (
  context: SpanStackContext,
  run: { readonly first: number; readonly count: number },
  columns: number,
): DebugDetails.RowDetails => {
  const frames =
    run.count === 1
      ? `${run.first + 1} of ${context.frames.length}`
      : `${run.first + 1}–${run.first + run.count} of ${context.frames.length}`

  const patterns = Array.join(context.ignoreList, ", ")
  const facts = DebugDetails.factsFor(["Frames", "Patterns"], columns)

  return {
    full: [
      Details.title("…ignored…", "muted"),
      ...DebugDetails.prose(`${plural(run.count, "span")} the ignore list folds into this row.`, columns),
      Details.blank,
      Details.fact("Frames", frames),
      ...facts.whole("Patterns", patterns, DebugDetails.copied({ name: "the ignore list", text: patterns })),
      ...Details.group("Actions", [
        DebugDetails.hint({ text: "Show them", command: CommandMap.span_stack_ignore_list }),
      ]),
    ],
    summary: [
      {
        line: Details.title(DebugDetails.fittedSegments(["…ignored…", `frames ${frames}`], columns), "muted"),
        rank: 0,
      },
      {
        line: Details.text(DebugDetails.fittedSegments(["ignore list", ...context.ignoreList], columns), "muted"),
        rank: 1,
      },
    ],
  }
}

const frameDetails =
  (context: SpanStackContext) =>
  (path: DebugDetails.SelectedPath, columns: number): DebugDetails.RowDetails =>
    path.rows.length > 1
      ? DebugDetails.nestedDetails(path, "An attribute", columns)
      : NodeSubject.match(path.root.node.subject, {
          Span: (span) => spanDetails(context, path, span, columns),
          ExternalSpan: (span) => externalDetails(context, path, span, columns),
          Ignored: (run) => ignoredDetails(context, run, columns),
          Value: () => DebugDetails.valueDetails(path, columns),
          Fiber: () => DebugDetails.valueDetails(path, columns),
          PauseOnDefects: () => DebugDetails.valueDetails(path, columns),
        })

export const spanStackDetails: DetailsOf<SpanStackContext> = (at) =>
  DebugDetails.paneDetails({ text: spanStackText, ...at, rowDetails: frameDetails(at.context) })

export const spanStackPane = panelPane(spanStackDetails)
