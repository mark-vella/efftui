import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Match from "effect/Match"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as String from "effect/String"

import type { Copyable } from "@efftui/commands/selection.ts"
import * as SourceLocation from "@efftui/editor/SourceLocation.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import type { CommandId } from "@efftui/keymap/keybind.ts"
import * as Details from "@efftui/ui/details.ts"
import * as DisplayText from "@efftui/ui/display-text.ts"

import * as Panel from "./panel.ts"
import * as PauseNotices from "./pause.ts"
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
  readonly empty: (notice: PauseNotices.PauseNotice) => Empty
}

type Empty = { readonly title: string; readonly reason: string }

export const emptyText: {
  (notice: PauseNotices.PauseNotice): (text: PaneText) => string
  (text: PaneText, notice: PauseNotices.PauseNotice): string
} = Function.dual(2, (text: PaneText, notice: PauseNotices.PauseNotice): string => {
  const { title, reason } = text.empty(notice)

  return `${title}: ${reason}.`
})

const sentence = (reason: string) => `${String.capitalize(reason)}.`

export const prose: {
  (columns: number): (text: string) => ReadonlyArray<DetailLine>
  (text: string, columns: number): ReadonlyArray<DetailLine>
} = Function.dual(2, (text: string, columns: number): ReadonlyArray<DetailLine> =>
  Function.pipe(
    text,
    DisplayText.wrapWords(columns),
    Array.map((row) => Details.text(row, "muted")),
  ),
)

const errorProse = (text: string, columns: number) =>
  Function.pipe(
    text,
    DisplayText.wrapWords(columns),
    Array.map((row) => Details.text(row, "error")),
  )

const longestValue = 20_000

const mostValueRows = 200

export const valueLines = (value: {
  readonly name: string
  readonly text: string
  readonly columns: number
}): ReadonlyArray<DetailLine> => {
  const { name, text, columns } = value
  const maybeCopy = Option.some<Copyable>({ name, text })
  const rows = Function.pipe(text, String.takeLeft(longestValue), DisplayText.wrapCells(columns))
  const shown = Array.take(rows, mostValueRows)
  const cut = text.length > longestValue || rows.length > mostValueRows

  return [
    ...Array.map(shown, (row) => Details.text(row, "text", maybeCopy)),
    ...(cut ? [Details.text("… more; y copies the whole value", "muted", maybeCopy)] : []),
  ]
}

export const hint = (shown: { readonly text: string; readonly command: CommandId }) =>
  Details.DetailLine.Hint({ ...shown, action: "" })

const factLabelCells = (labels: ReadonlyArray<string>, columns: number) =>
  Number.min(
    Array.reduce(labels, 0, (widest, label) => Number.max(widest, DisplayText.cellWidth(label))) + 2,
    Details.mostFactLabelCells(columns),
  )

type Facts = {
  readonly location: (label: string, location: SourceLocation.SourceLocation) => DetailLine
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
    location: (label: string, location: SourceLocation.SourceLocation) => {
      const whole = SourceLocation.locationLabel(location)

      return Details.fact(
        label,
        DisplayText.startEllipsis(whole, valueCells),
        Option.some({ name: "the location", text: whole }),
      )
    },
    whole: (
      label: string,
      value: string,
      maybeCopy: Option.Option<Copyable> = Option.none(),
      tone: Details.Tone = "text",
    ): ReadonlyArray<DetailLine> => {
      const [first = "", ...rest] = DisplayText.wrapWords(value, valueCells)

      return [
        Details.fact(label, first, maybeCopy, tone),
        ...Array.map(rest, (row) => Details.text(`${" ".repeat(labelCells)}${row}`, tone, maybeCopy)),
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

      return DisplayText.cellWidth(Array.join(longer, " · ")) <= columns || kept.length === 0 ? longer : kept
    }),
    Array.join(" · "),
  ),
)

export const copied = (copy: Copyable) => Option.some(copy)

export const currentFiberText = PauseNotices.CurrentFiber.match({
  Unread: () => "not read",
  Reading: () => "reading…",
  Outside: () => "none: paused outside any fiber",
  Current: (current) => `${PauseNotices.fiberName(current.fiber)} (current)`,
})

export const fiberFact = (current: PauseNotices.CurrentFiber) =>
  PauseNotices.CurrentFiber.match(current, {
    Unread: () => Details.fact("Fiber", currentFiberText(current), Option.none(), "muted"),
    Reading: () => Details.fact("Fiber", currentFiberText(current), Option.none(), "muted"),
    Outside: () => Details.fact("Fiber", currentFiberText(current), Option.none(), "muted"),
    Current: (position) =>
      Details.fact(
        "Fiber",
        currentFiberText(current),
        copied({ name: "the fiber", text: PauseNotices.fiberName(position.fiber) }),
      ),
  })

export const isDefect = PauseNotices.PauseNotice.guards.Defect

export const shortLocation = (maybeLocation: Option.Option<SourceLocation.SourceLocation>) =>
  Option.match(maybeLocation, { onNone: () => "no location", onSome: SourceLocation.shortLocationLabel })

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
  Function.pipe(
    remedy,
    remedyPhrases,
    DisplayText.wrapPhrases(columns),
    Array.map((row) => Details.text(row, "muted")),
  )

const bunNote =
  "Bun stops reporting pauses after another debugger connects and leaves; detach and attach again if that happens."

const attachHint = (facts: PauseNotices.DebugFacts) =>
  facts.heldElsewhere ? [] : [hint({ text: "Attach", command: CommandMap.debug_attach })]

const pauseHint = (facts: PauseNotices.DebugFacts) =>
  facts.heldElsewhere ? [] : [hint({ text: "Pause", command: CommandMap.debug_pause_resume })]

const sessionLines = (text: PaneText, facts: PauseNotices.DebugFacts, columns: number): ReadonlyArray<DetailLine> =>
  PauseNotices.PauseNotice.match(facts.notice, {
    Detached: () => [Details.title("No debug session"), ...remedyLines("StartDebuggee", columns), ...attachHint(facts)],
    Attaching: (attaching) => [
      Details.title("Attaching", "info"),
      ...valueLines({ name: "the address", text: attaching.url, columns }),
    ],
    Running: (running) => [
      Details.title("Running", "success"),
      ...prose(text.running, columns),
      ...pauseHint(facts),
      ...(Option.contains(running.dialect, "WebKit") ? prose(bunNote, columns) : []),
    ],
    Reading: () => [Details.title("Paused"), ...prose(`Reading the ${text.things}…`, columns)],
    Defect: () => [Details.title("Paused"), ...prose(`Reading the ${text.things}…`, columns)],
    Stopped: () => [Details.title("Paused"), ...prose(`Reading the ${text.things}…`, columns)],
    Unchecked: () => [Details.title("Paused"), ...prose(`Reading the ${text.things}…`, columns)],
    Detaching: () => [Details.title("Detaching…", "muted")],
    Failed: (failed) => [
      Details.title("Debug session failed", "error"),
      ...Option.match(failed.problem, { onNone: () => [], onSome: (reason) => errorProse(reason, columns) }),
      ...remedyLines(failed.remedy, columns),
      ...(failed.remedy === "FollowMessage" ? [] : attachHint(facts)),
    ],
  })

const ranked = (lines: ReadonlyArray<DetailLine>): RowDetails => ({
  full: lines,
  summary: Array.map(lines, (line, rank) => ({ line, rank })),
})

type Pane = {
  readonly text: PaneText
  readonly context: Panel.PanelContext
  readonly phase: Panel.PanelPhase
}

const stateDetails = (pane: Pane, columns: number) =>
  Match.value(pane.phase).pipe(
    Match.when("waiting", () => ranked(sessionLines(pane.text, pane.context.facts, columns))),
    Match.when("capturing", () => ranked([Details.title(`Reading the ${pane.text.things}…`, "muted")])),
    Match.when("unavailable", () =>
      ranked([
        Details.title(`Could not read the ${pane.text.things}`, "error"),
        ...Option.match(pane.context.problem, {
          onNone: () => [],
          onSome: (problem) => errorProse(problem.text, columns),
        }),
      ]),
    ),
    Match.when("captured", () => {
      const { title, reason } = pane.text.empty(pane.context.facts.notice)

      return ranked([Details.title(title), ...prose(sentence(reason), columns)])
    }),
    Match.exhaustive,
  )

const selectedPath = (context: Panel.PanelContext): Option.Option<SelectedPath> =>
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
  const columns = Panel.detailsColumns(context)

  const details = PauseNotices.isSessionless(context.facts.notice)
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
} = Function.dual(2, (path: SelectedPath, columns: number): RowDetails => ({
  full: [
    Details.title(path.selected.node.label, "text", copied({ name: "the name", text: path.selected.node.label })),
    ...Details.group("Value", valueLines({ name: path.selected.node.label, text: path.selected.node.detail, columns })),
  ],
  summary: [
    {
      line: Details.title(
        fittedSegments([path.selected.node.label, DisplayText.firstLine(path.selected.node.detail)], columns),
      ),
      rank: 0,
    },
  ],
}))

export const nestedDetails: {
  (holder: string, columns: number): (path: SelectedPath) => RowDetails
  (path: SelectedPath, holder: string, columns: number): RowDetails
} = Function.dual(3, (path: SelectedPath, holder: string, columns: number): RowDetails => {
  const { selected } = path

  const parent = Function.pipe(
    path.rows,
    Array.get(path.rows.length - 2),
    Option.getOrElse(() => path.root),
  )

  return {
    full: [
      Details.title(selected.node.label, "text", copied({ name: "the name", text: selected.node.label })),
      ...prose(`${holder} of ${parent.node.label}.`, columns),
      ...Details.group("Value", valueLines({ name: selected.node.label, text: selected.node.detail, columns })),
    ],
    summary: [
      {
        line: Details.title(
          fittedSegments([selected.node.label, DisplayText.firstLine(selected.node.detail)], columns),
        ),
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
