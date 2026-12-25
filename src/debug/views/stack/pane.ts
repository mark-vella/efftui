import * as Array from "effect/Array"
import * as Option from "effect/Option"

import {
  copied,
  countedNames,
  currentFiberText,
  factsFor,
  fiberFact,
  fittedSegments,
  hint,
  isDefect,
  nestedDetails,
  paneDetails,
  prose,
  shortLocation,
  valueDetails,
} from "@efftui/debug/details.ts"
import type { PaneText, RowDetails, SelectedPath } from "@efftui/debug/details.ts"
import { panelPane } from "@efftui/debug/panel.ts"
import type { DetailsOf } from "@efftui/debug/panel.ts"
import { knownChildren, NodeSubject } from "@efftui/debug/tree.ts"
import type { SourceLocation } from "@efftui/editor/SourceLocation.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import * as Details from "@efftui/ui/details.ts"
import { plural } from "@efftui/ui/display-text.ts"

import type { SpanStackContext } from "./machine.ts"

export const spanStackText: PaneText = {
  title: "Selected frame",
  things: "spans",
  running: "Pause to inspect the spans of the paused fiber.",
  empty: (notice) =>
    isDefect(notice)
      ? { title: "No open spans", reason: "the spans the dying fiber opened have ended" }
      : { title: "No spans", reason: "the paused fiber is outside any span" },
}

const positionOf = (context: SpanStackContext, key: string) =>
  Option.match(
    Array.findFirstIndex(context.frames, (frame) => frame.key === key),
    { onNone: () => "not in the stack", onSome: (index) => `${index + 1} of ${context.frames.length}` },
  )

const spanIntro = (context: SpanStackContext, key: string) =>
  Array.head(context.frames).pipe(
    Option.filter((innermost) => innermost.key === key),
    Option.match({
      onNone: () => "A span enclosing the one above it.",
      onSome: () =>
        isDefect(context.facts.notice)
          ? "The innermost span still open at the defect: the spans the dying fiber opened have ended."
          : "The innermost span of the paused fiber.",
    }),
  )

const spanLabels = ["Location", "Span", "Trace", "Attrs", "Frame", "Fiber"]

const externalLabels = ["Span", "Trace", "Frame", "Fiber"]

const idFacts = (facts: ReturnType<typeof factsFor>, spanId: string, traceId: string) => [
  ...facts.whole("Span", spanId, copied({ name: "the span ID", text: spanId })),
  ...facts.whole("Trace", traceId, copied({ name: "the trace ID", text: traceId })),
]

const idsLine = (spanId: string, traceId: string, columns: number) =>
  Details.text(fittedSegments([`span ${spanId}`, `trace ${traceId}`], columns), "muted")

const spanDetails = (
  context: SpanStackContext,
  path: SelectedPath,
  span: { readonly spanId: string; readonly traceId: string; readonly location: Option.Option<SourceLocation> },
  columns: number,
): RowDetails => {
  const { node: frame } = path.root
  const facts = factsFor(spanLabels, columns)

  const attributes = knownChildren(context.tree, frame).pipe(
    Option.map(Array.map(({ label }) => label)),
    Option.getOrElse(() => []),
  )

  return {
    full: [
      Details.title(frame.label, "text", copied({ name: "the span name", text: frame.label })),
      ...prose(spanIntro(context, frame.key), columns),
      Details.blank,
      Option.match(span.location, {
        onNone: () => Details.fact("Location", "not recorded", Option.none(), "muted"),
        onSome: (location) => facts.location("Location", location),
      }),
      ...idFacts(facts, span.spanId, span.traceId),
      ...facts.whole(
        "Attrs",
        countedNames(attributes),
        copied({ name: "the attribute names", text: Array.join(attributes, ", ") }),
      ),
      Details.fact("Frame", positionOf(context, frame.key)),
      fiberFact(context.facts.current),
      ...Details.group("Actions", [
        ...(Array.isReadonlyArrayNonEmpty(attributes)
          ? [hint({ text: "Expand", command: CommandMap.tree_toggle })]
          : []),
        ...(Option.isSome(span.location) ? [hint({ text: "Open source", command: CommandMap.location_reveal })] : []),
        hint({ text: "Ignore list", command: CommandMap.span_stack_ignore_list }),
      ]),
    ],
    summary: [
      {
        line: Details.title(fittedSegments([frame.label, shortLocation(span.location)], columns)),
        rank: 0,
      },
      {
        line: Details.text(
          fittedSegments(
            [
              `frame ${positionOf(context, frame.key)}`,
              plural(attributes.length, "attribute"),
              currentFiberText(context.facts.current),
            ],
            columns,
          ),
        ),
        rank: 1,
      },
      { line: idsLine(span.spanId, span.traceId, columns), rank: 2 },
    ],
  }
}

const externalDetails = (
  context: SpanStackContext,
  path: SelectedPath,
  span: { readonly spanId: string; readonly traceId: string },
  columns: number,
): RowDetails => {
  const facts = factsFor(externalLabels, columns)
  const position = `frame ${positionOf(context, path.root.node.key)}`

  return {
    full: [
      Details.title("external span"),
      ...prose("A span from another process: only its IDs reached this one.", columns),
      Details.blank,
      ...idFacts(facts, span.spanId, span.traceId),
      Details.fact("Frame", positionOf(context, path.root.node.key)),
      fiberFact(context.facts.current),
    ],
    summary: [
      { line: Details.title("external span · no location"), rank: 0 },
      {
        line: Details.text(fittedSegments([position, currentFiberText(context.facts.current)], columns)),
        rank: 1,
      },
      { line: idsLine(span.spanId, span.traceId, columns), rank: 2 },
    ],
  }
}

const ignoredDetails = (
  context: SpanStackContext,
  run: { readonly first: number; readonly count: number },
  columns: number,
): RowDetails => {
  const frames =
    run.count === 1
      ? `${run.first + 1} of ${context.frames.length}`
      : `${run.first + 1}–${run.first + run.count} of ${context.frames.length}`

  const patterns = Array.join(context.ignoreList, ", ")
  const facts = factsFor(["Frames", "Patterns"], columns)

  return {
    full: [
      Details.title("…ignored…", "muted"),
      ...prose(`${plural(run.count, "span")} the ignore list folds into this row.`, columns),
      Details.blank,
      Details.fact("Frames", frames),
      ...facts.whole("Patterns", patterns, copied({ name: "the ignore list", text: patterns })),
      ...Details.group("Actions", [hint({ text: "Show them", command: CommandMap.span_stack_ignore_list })]),
    ],
    summary: [
      { line: Details.title(fittedSegments(["…ignored…", `frames ${frames}`], columns), "muted"), rank: 0 },
      { line: Details.text(fittedSegments(["ignore list", ...context.ignoreList], columns), "muted"), rank: 1 },
    ],
  }
}

const frameDetails =
  (context: SpanStackContext) =>
  (path: SelectedPath, columns: number): RowDetails =>
    path.rows.length > 1
      ? nestedDetails(path, "An attribute", columns)
      : NodeSubject.match(path.root.node.subject, {
          Span: (span) => spanDetails(context, path, span, columns),
          ExternalSpan: (span) => externalDetails(context, path, span, columns),
          Ignored: (run) => ignoredDetails(context, run, columns),
          Value: () => valueDetails(path, columns),
          Fiber: () => valueDetails(path, columns),
          PauseOnDefects: () => valueDetails(path, columns),
        })

export const spanStackDetails: DetailsOf<SpanStackContext> = (at) =>
  paneDetails({ text: spanStackText, ...at, rowDetails: frameDetails(at.context) })

export const spanStackPane = panelPane(spanStackDetails)
