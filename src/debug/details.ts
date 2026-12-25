import * as Array from "effect/Array"
import * as Function from "effect/Function"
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

export const emptyText: {
  (notice: PauseNotice): (text: PaneText) => string
  (text: PaneText, notice: PauseNotice): string
} = Function.dual(2, (text: PaneText, notice: PauseNotice): string => {
  const { title, reason } = text.empty(notice)

  return `${title}: ${reason}.`
})

const sentence = (reason: string) => `${String.capitalize(reason)}.`

export const prose: {
  (columns: number): (text: string) => ReadonlyArray<DetailLine>
  (text: string, columns: number): ReadonlyArray<DetailLine>
} = Function.dual(2, (text: string, columns: number): ReadonlyArray<DetailLine> =>
  Array.map(wrapWords(text, columns), (row) => Details.text(row, "muted")),
)

const errorProse = (text: string, columns: number) =>
  Array.map(wrapWords(text, columns), (row) => Details.text(row, "error"))

const longestValue = 20_000

const mostValueRows = 200

export const valueLines = (value: {
  readonly name: string
  readonly text: string
  readonly columns: number
}): ReadonlyArray<DetailLine> => {
  const { name, text, columns } = value
  const copy = Option.some<Copyable>({ name, text })
  const rows = wrapCells(String.takeLeft(text, longestValue), columns)
  const shown = Array.take(rows, mostValueRows)
  const cut = text.length > longestValue || rows.length > mostValueRows

  return [
    ...Array.map(shown, (row) => Details.text(row, "text", copy)),
    ...(cut ? [Details.text("… more; y copies the whole value", "muted", copy)] : []),
  ]
}

export const hint = (shown: { readonly text: string; readonly command: CommandId }) =>
  Details.DetailLine.Hint({ ...shown, action: "" })

const factLabelCells = (labels: ReadonlyArray<string>, columns: number) =>
  Number.min(
    Array.reduce(labels, 0, (widest, label) => Number.max(widest, cellWidth(label))) + 2,
    Details.mostFactLabelCells(columns),
  )

type Facts = {
  readonly location: (label: string, location: SourceLocation) => DetailLine
  readonly whole: (
    label: string,
    value: string,
    copy?: Option.Option<Copyable>,
    tone?: Details.Tone,
  ) => ReadonlyArray<DetailLine>
}

export const factsFor: {
  (columns: number): (labels: ReadonlyArray<string>) => Facts
  (labels: ReadonlyArray<string>, columns: number): Facts
} = Function.dual(2, (labels: ReadonlyArray<string>, columns: number): Facts => {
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
})

export const fittedSegments: {
  (columns: number): (segments: ReadonlyArray<string>) => string
  (segments: ReadonlyArray<string>, columns: number): string
} = Function.dual(2, (segments: ReadonlyArray<string>, columns: number): string =>
  Function.pipe(
    segments,
    Array.reduce(Array.empty<string>(), (kept, segment) => {
      const longer = Array.append(kept, segment)

      return cellWidth(Array.join(longer, " · ")) <= columns || kept.length === 0 ? longer : kept
    }),
    Array.join(" · "),
  ),
)

export const copied = (copy: Copyable) => Option.some(copy)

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
    Current: ({ fiber }) =>
      Details.fact("Fiber", currentFiberText(current), copied({ name: "the fiber", text: fiberName(fiber) })),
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

const attachHint = ({ heldElsewhere }: DebugFacts) =>
  heldElsewhere ? [] : [hint({ text: "Attach", command: CommandMap.debug_attach })]

const pauseHint = ({ heldElsewhere }: DebugFacts) =>
  heldElsewhere ? [] : [hint({ text: "Pause", command: CommandMap.debug_pause_resume })]

const sessionLines = (text: PaneText, facts: DebugFacts, columns: number): ReadonlyArray<DetailLine> =>
  PauseNotice.match(facts.notice, {
    Detached: () => [Details.title("No debug session"), ...remedyLines("StartDebuggee", columns), ...attachHint(facts)],
    Attaching: ({ url }) => [
      Details.title("Attaching", "info"),
      ...valueLines({ name: "the address", text: url, columns }),
    ],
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
      ...Option.match(problem, { onNone: () => [], onSome: (reason) => errorProse(reason, columns) }),
      ...remedyLines(remedy, columns),
      ...(remedy === "FollowMessage" ? [] : attachHint(facts)),
    ],
  })

const ranked = (lines: ReadonlyArray<DetailLine>): RowDetails => ({
  full: lines,
  summary: Array.map(lines, (line, rank) => ({ line, rank })),
})

type Pane = {
  readonly text: PaneText
  readonly context: PanelContext
  readonly phase: PanelPhase
}

const stateDetails = ({ text, context, phase }: Pane, columns: number) =>
  Match.value(phase).pipe(
    Match.when("waiting", () => ranked(sessionLines(text, context.facts, columns))),
    Match.when("capturing", () => ranked([Details.title(`Reading the ${text.things}…`, "muted")])),
    Match.when("unavailable", () =>
      ranked([
        Details.title(`Could not read the ${text.things}`, "error"),
        ...Option.match(context.problem, {
          onNone: () => [],
          onSome: (problem) => errorProse(problem.text, columns),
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
  Function.pipe(
    cursorPath(context.tree),
    Option.liftPredicate(Array.isReadonlyArrayNonEmpty),
    Option.map((rows) => ({
      rows,
      selected: Array.lastNonEmpty(rows),
      root: Array.headNonEmpty(rows),
    })),
  )

export const paneDetails = (
  pane: Pane & { readonly rowDetails: (path: SelectedPath, columns: number) => RowDetails },
): Details.DetailsView => {
  const { text, context, phase, rowDetails } = pane
  const columns = detailsColumns(context)

  const details = isSessionless(context.facts.notice)
    ? ranked(sessionLines(text, context.facts, columns))
    : selectedPath(context).pipe(
        Option.filter(() => phase === "captured"),
        Option.match({
          onNone: () => stateDetails(pane, columns),
          onSome: (path) => rowDetails(path, columns),
        }),
      )

  return { title: text.title, ...details }
}

export const valueDetails: {
  (columns: number): (path: SelectedPath) => RowDetails
  (path: SelectedPath, columns: number): RowDetails
} = Function.dual(2, ({ selected }: SelectedPath, columns: number): RowDetails => ({
  full: [
    Details.title(selected.node.label, "text", copied({ name: "the name", text: selected.node.label })),
    ...Details.group("Value", valueLines({ name: selected.node.label, text: selected.node.detail, columns })),
  ],
  summary: [
    { line: Details.title(fittedSegments([selected.node.label, firstLine(selected.node.detail)], columns)), rank: 0 },
  ],
}))

export const nestedDetails: {
  (holder: string, columns: number): (path: SelectedPath) => RowDetails
  (path: SelectedPath, holder: string, columns: number): RowDetails
} = Function.dual(3, (path: SelectedPath, holder: string, columns: number): RowDetails => {
  const { selected } = path
  const parent = Option.getOrElse(Array.get(path.rows, path.rows.length - 2), () => path.root)

  return {
    full: [
      Details.title(selected.node.label, "text", copied({ name: "the name", text: selected.node.label })),
      ...prose(`${holder} of ${parent.node.label}.`, columns),
      ...Details.group("Value", valueLines({ name: selected.node.label, text: selected.node.detail, columns })),
    ],
    summary: [
      {
        line: Details.title(fittedSegments([selected.node.label, firstLine(selected.node.detail)], columns)),
        rank: 0,
      },
      { line: Details.text(`${holder} of ${parent.node.label}`, "muted"), rank: 1 },
    ],
  }
})

export const countedNames = (names: ReadonlyArray<string>) =>
  Array.match(names, {
    onEmpty: () => "none",
    onNonEmpty: (some) => `${some.length} · ${Array.join(some, ", ")}`,
  })
