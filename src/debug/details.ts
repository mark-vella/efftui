import * as Array from "effect/Array"
import * as Match from "effect/Match"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as String from "effect/String"

import type { Copyable } from "@efftui/commands/selection.ts"
import { locationLabel, shortLocationLabel } from "@efftui/editor/SourceLocation.ts"
import type { SourceLocation } from "@efftui/editor/SourceLocation.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import type { CommandId } from "@efftui/keymap/keybind.ts"
import * as Details from "@efftui/ui/details.ts"
import { cellWidth, firstLine, startEllipsis, wrapCells, wrapPhrases, wrapWords } from "@efftui/ui/display-text.ts"

import { detailsColumns } from "./panel.ts"
import type { PanelContext, PanelPhase } from "./panel.ts"
import { CurrentFiber, fiberName, isSessionless, PauseNotice } from "./pause.ts"
import type { DebugFacts } from "./pause.ts"
import type { Remedy } from "./problem.ts"
import { cursorPath } from "./tree.ts"
import type { TreeRow } from "./tree.ts"

export type DetailLine = Details.DetailLine

export type RowDetails = {
  readonly full: ReadonlyArray<DetailLine>
  readonly summary: ReadonlyArray<Details.Ranked>
}

export type SelectedPath = {
  readonly rows: Array.NonEmptyReadonlyArray<TreeRow>
  readonly selected: TreeRow
  readonly root: TreeRow
}

export type PaneText = {
  readonly title: string
  readonly things: string
  readonly running: string
  readonly empty: (notice: PauseNotice) => Empty
}

type Empty = { readonly title: string; readonly reason: string }

export const emptyText = (text: PaneText, notice: PauseNotice) => {
  const { title, reason } = text.empty(notice)

  return `${title}: ${reason}.`
}

const sentence = (reason: string) => `${String.capitalize(reason)}.`

export const prose = (text: string, columns: number, tone: Details.Tone = "muted") =>
  Array.map(wrapWords(text, columns), (row) => Details.text(row, tone))

const longestValue = 20_000

const mostValueRows = 200

export const valueLines = (name: string, text: string, columns: number): ReadonlyArray<DetailLine> => {
  const copy = Option.some<Copyable>({ name, text })
  const rows = wrapCells(String.takeLeft(text, longestValue), columns)
  const shown = Array.take(rows, mostValueRows)
  const cut = text.length > longestValue || rows.length > mostValueRows

  return [
    ...Array.map(shown, (row) => Details.text(row, "text", copy)),
    ...(cut ? [Details.text("… more; y copies the whole value", "muted", copy)] : []),
  ]
}

export const hint = (text: string, command: CommandId) => Details.DetailLine.Hint({ text, command, action: "" })

const factLabelCells = (labels: ReadonlyArray<string>, columns: number) =>
  Number.min(
    Array.reduce(labels, 0, (widest, label) => Number.max(widest, cellWidth(label))) + 2,
    Details.mostFactLabelCells(columns),
  )

export const factsFor = (labels: ReadonlyArray<string>, columns: number) => {
  const labelCells = factLabelCells(labels, columns)
  const valueCells = Number.max(columns - labelCells, 1)

  return {
    location: (label: string, location: SourceLocation) => {
      const whole = locationLabel(location)

      return Details.fact(label, startEllipsis(whole, valueCells), Option.some({ name: "the location", text: whole }))
    },
    whole: (
      label: string,
      value: string,
      copy: Option.Option<Copyable> = Option.none(),
      tone: Details.Tone = "text",
    ): ReadonlyArray<DetailLine> => {
      const [first = "", ...rest] = wrapWords(value, valueCells)

      return [
        Details.fact(label, first, copy, tone),
        ...Array.map(rest, (row) => Details.text(`${" ".repeat(labelCells)}${row}`, tone, copy)),
      ]
    },
  }
}

export const fittedSegments = (segments: ReadonlyArray<string>, columns: number) =>
  Array.join(
    Array.reduce(segments, Array.empty<string>(), (kept, segment) =>
      cellWidth(Array.join([...kept, segment], " · ")) <= columns || kept.length === 0 ? [...kept, segment] : kept,
    ),
    " · ",
  )

export const copied = (name: string, text: string) => Option.some<Copyable>({ name, text })

export const currentFiberText = CurrentFiber.match({
  Unread: () => "not read",
  Reading: () => "reading…",
  Outside: () => "none: paused outside any fiber",
  Current: ({ fiber }) => `${fiberName(fiber)} (current)`,
})

export const fiberFact = (current: CurrentFiber) =>
  CurrentFiber.match(current, {
    Unread: () => Details.fact("Fiber", currentFiberText(current), Option.none(), "muted"),
    Reading: () => Details.fact("Fiber", currentFiberText(current), Option.none(), "muted"),
    Outside: () => Details.fact("Fiber", currentFiberText(current), Option.none(), "muted"),
    Current: ({ fiber }) => Details.fact("Fiber", currentFiberText(current), copied("the fiber", fiberName(fiber))),
  })

export const isDefect = PauseNotice.guards.Defect

export const shortLocation = (location: Option.Option<SourceLocation>) =>
  Option.match(location, { onNone: () => "no location", onSome: shortLocationLabel })

const remedyPhrases = Match.type<Remedy>().pipe(
  Match.when("StartDebuggee", () => [
    "Start your program with",
    "node --inspect",
    "or",
    "bun --inspect,",
    "then attach.",
  ]),
  Match.when("FreeDebuggee", () => ["Close the other debugger", "attached to your program,", "then attach again."]),
  Match.when("RestartDebuggee", () => ["Restart your program", "without the other Effect tool,", "then attach again."]),
  Match.when("TakeControl", () => ["Turn agent control off", "to take the debugger back,", "then attach again."]),
  Match.when("FollowMessage", () => []),
  Match.exhaustive,
)

const remedyLines = (remedy: Remedy, columns: number) =>
  Array.map(wrapPhrases(remedyPhrases(remedy), columns), (row) => Details.text(row, "muted"))

const bunNote =
  "Bun stops reporting pauses after another debugger connects and leaves; detach and attach again if that happens."

const attachHint = ({ heldElsewhere }: DebugFacts) => (heldElsewhere ? [] : [hint("Attach", CommandMap.debug_attach)])

const pauseHint = ({ heldElsewhere }: DebugFacts) =>
  heldElsewhere ? [] : [hint("Pause", CommandMap.debug_pause_resume)]

const sessionLines = (text: PaneText, facts: DebugFacts, columns: number): ReadonlyArray<DetailLine> =>
  PauseNotice.match(facts.notice, {
    Detached: () => [Details.title("No debug session"), ...remedyLines("StartDebuggee", columns), ...attachHint(facts)],
    Attaching: ({ url }) => [Details.title("Attaching", "info"), ...valueLines("the address", url, columns)],
    Running: ({ dialect }) => [
      Details.title("Running", "success"),
      ...prose(text.running, columns),
      ...pauseHint(facts),
      ...(Option.contains(dialect, "WebKit") ? prose(bunNote, columns) : []),
    ],
    Reading: () => [Details.title("Paused"), ...prose(`Reading the ${text.things}…`, columns)],
    Defect: () => [Details.title("Paused"), ...prose(`Reading the ${text.things}…`, columns)],
    Stopped: () => [Details.title("Paused"), ...prose(`Reading the ${text.things}…`, columns)],
    Unchecked: () => [Details.title("Paused"), ...prose(`Reading the ${text.things}…`, columns)],
    Detaching: () => [Details.title("Detaching…", "muted")],
    Failed: ({ problem, remedy }) => [
      Details.title("Debug session failed", "error"),
      ...Option.match(problem, { onNone: () => [], onSome: (reason) => prose(reason, columns, "error") }),
      ...remedyLines(remedy, columns),
      ...(remedy === "FollowMessage" ? [] : attachHint(facts)),
    ],
  })

const ranked = (lines: ReadonlyArray<DetailLine>): RowDetails => ({
  full: lines,
  summary: Array.map(lines, (line, rank) => ({ line, rank })),
})

const stateDetails = (text: PaneText, context: PanelContext, phase: PanelPhase, columns: number) =>
  Match.value(phase).pipe(
    Match.when("waiting", () => ranked(sessionLines(text, context.facts, columns))),
    Match.when("capturing", () => ranked([Details.title(`Reading the ${text.things}…`, "muted")])),
    Match.when("unavailable", () =>
      ranked([
        Details.title(`Could not read the ${text.things}`, "error"),
        ...Option.match(context.problem, {
          onNone: () => [],
          onSome: (problem) => prose(problem.text, columns, "error"),
        }),
      ]),
    ),
    Match.when("captured", () => {
      const { title, reason } = text.empty(context.facts.notice)

      return ranked([Details.title(title), ...prose(sentence(reason), columns)])
    }),
    Match.exhaustive,
  )

const selectedPath = (context: PanelContext): Option.Option<SelectedPath> =>
  Option.map(Array.match(cursorPath(context.tree), { onEmpty: Option.none, onNonEmpty: Option.some }), (rows) => ({
    rows,
    selected: Array.lastNonEmpty(rows),
    root: Array.headNonEmpty(rows),
  }))

export const paneDetails = (
  text: PaneText,
  context: PanelContext,
  phase: PanelPhase,
  rowDetails: (path: SelectedPath, columns: number) => RowDetails,
): Details.DetailsView => {
  const columns = detailsColumns(context)

  const details = isSessionless(context.facts.notice)
    ? ranked(sessionLines(text, context.facts, columns))
    : Option.match(
        Option.filter(selectedPath(context), () => phase === "captured"),
        {
          onNone: () => stateDetails(text, context, phase, columns),
          onSome: (path) => rowDetails(path, columns),
        },
      )

  return { title: text.title, ...details }
}

export const valueDetails = ({ selected }: SelectedPath, columns: number): RowDetails => ({
  full: [
    Details.title(selected.node.label, "text", copied("the name", selected.node.label)),
    ...Details.group("Value", valueLines(selected.node.label, selected.node.detail, columns)),
  ],
  summary: [
    { line: Details.title(fittedSegments([selected.node.label, firstLine(selected.node.detail)], columns)), rank: 0 },
  ],
})

export const nestedDetails = (path: SelectedPath, holder: string, columns: number): RowDetails => {
  const { selected } = path
  const parent = Option.getOrElse(Array.get(path.rows, path.rows.length - 2), () => path.root)

  return {
    full: [
      Details.title(selected.node.label, "text", copied("the name", selected.node.label)),
      ...prose(`${holder} of ${parent.node.label}.`, columns),
      ...Details.group("Value", valueLines(selected.node.label, selected.node.detail, columns)),
    ],
    summary: [
      {
        line: Details.title(fittedSegments([selected.node.label, firstLine(selected.node.detail)], columns)),
        rank: 0,
      },
      { line: Details.text(`${holder} of ${parent.node.label}`, "muted"), rank: 1 },
    ],
  }
}

export const countedNames = (names: ReadonlyArray<string>) =>
  Array.match(names, {
    onEmpty: () => "none",
    onNonEmpty: (some) => `${some.length} · ${Array.join(some, ", ")}`,
  })
