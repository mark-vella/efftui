import * as Option from "effect/Option"

import {
  copied,
  currentFiberText,
  factsFor,
  fittedSegments,
  fiberFact,
  hint,
  nestedDetails,
  paneDetails,
  prose,
  shortLocation,
  valueLines,
} from "@efftui/debug/details.ts"
import type { PaneText, RowDetails, SelectedPath } from "@efftui/debug/details.ts"
import { panelPane } from "@efftui/debug/panel.ts"
import type { DetailsOf } from "@efftui/debug/panel.ts"
import { PauseNotice } from "@efftui/debug/pause.ts"
import { NodeChildren, NodeSubject } from "@efftui/debug/tree.ts"
import type { SourceLocation } from "@efftui/editor/SourceLocation.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import * as Details from "@efftui/ui/details.ts"
import { firstLine } from "@efftui/ui/display-text.ts"

import type { BreakpointsContext } from "./machine.ts"

export const defectLocation = (context: BreakpointsContext) =>
  Option.flatMap(context.reveal, ({ location }) => location)

export const breakpointsText: PaneText = {
  title: "Selected value",
  things: "values",
  running: "Pause on a defect to inspect the value it carried.",
  empty: () => ({ title: "Nothing to reveal", reason: "the program's pause on defects setting is not read yet" }),
}

const settingText = (setting: Option.Option<boolean>) =>
  Option.match(setting, { onNone: () => "unknown", onSome: (enabled) => (enabled ? "on" : "off") })

const thisPause = PauseNotice.match({
  Detached: () => "no session",
  Attaching: () => "no session",
  Running: () => "running",
  Reading: () => "reading…",
  Defect: ({ location }) => `a defect at ${shortLocation(location)}`,
  Stopped: ({ reason }) => `no defect · paused (${reason})`,
  Unchecked: ({ reason }) => `unknown, the defect check failed · paused (${reason})`,
  Detaching: () => "no session",
  Failed: () => "no session",
})

const pauseLocation = PauseNotice.match({
  Detached: () => Option.none<SourceLocation>(),
  Attaching: () => Option.none<SourceLocation>(),
  Running: () => Option.none<SourceLocation>(),
  Reading: () => Option.none<SourceLocation>(),
  Defect: ({ location }) => location,
  Stopped: ({ location }) => location,
  Unchecked: ({ location }) => location,
  Detaching: () => Option.none<SourceLocation>(),
  Failed: () => Option.none<SourceLocation>(),
})

const settingDetails = (context: BreakpointsContext, columns: number): RowDetails => {
  const setting = settingText(context.pauseOnDefects)
  const pause = thisPause(context.facts.notice)
  const facts = factsFor(["Setting", "Pause", "Location"], columns)

  return {
    full: [
      Details.title("Pause on defects"),
      ...prose(
        "Pauses the program where an Effect fiber dies with a defect, once per defect. The setting is the program's own: every session shares it, and detaching turns it off.",
        columns,
      ),
      Details.blank,
      Details.fact("Setting", setting),
      ...facts.whole("Pause", pause),
      ...Option.match(pauseLocation(context.facts.notice), {
        onNone: () => [],
        onSome: (where) => [facts.location("Location", where)],
      }),
      ...Details.group("Actions", [
        hint({ text: "Toggle", command: CommandMap.tree_toggle }),
        hint({ text: "Toggle anywhere", command: CommandMap.debug_pause_on_defects }),
      ]),
    ],
    summary: [
      { line: Details.title(`Pause on defects · ${setting}`), rank: 0 },
      { line: Details.text(fittedSegments([`this pause: ${pause}`], columns)), rank: 1 },
      { line: hint({ text: "Toggle anywhere", command: CommandMap.debug_pause_on_defects }), rank: 2 },
    ],
  }
}

const revealedLabels = ["Location", "Fiber", "Pause on"]

const revealedDetails = (context: BreakpointsContext, path: SelectedPath, columns: number): RowDetails => {
  const { node: value } = path.selected
  const location = defectLocation(context)
  const setting = settingText(context.pauseOnDefects)
  const facts = factsFor(revealedLabels, columns)

  return {
    full: [
      Details.title(value.label, "text", copied({ name: "the name", text: value.label })),
      ...prose("The value the defect carried, revealed where it was raised.", columns),
      Details.blank,
      Option.match(location, {
        onNone: () => Details.fact("Location", "unknown", Option.none(), "muted"),
        onSome: (raised) => facts.location("Location", raised),
      }),
      fiberFact(context.facts.current),
      Details.fact("Pause on", `defects ${setting}`),
      ...Details.group("Value", valueLines({ name: value.label, text: value.detail, columns })),
      ...Details.group("Actions", [
        ...(NodeChildren.guards.Leaf(value.children)
          ? []
          : [hint({ text: "Expand", command: CommandMap.tree_toggle })]),
        ...(Option.isSome(location) ? [hint({ text: "Open source", command: CommandMap.location_reveal })] : []),
        hint({ text: "Copy value", command: CommandMap.value_copy }),
      ]),
    ],
    summary: [
      { line: Details.title(fittedSegments([value.label, firstLine(value.detail)], columns)), rank: 0 },
      {
        line: Details.text(
          fittedSegments([`raised at ${shortLocation(location)}`, `pause on defects ${setting}`], columns),
        ),
        rank: 1,
      },
      { line: Details.text(currentFiberText(context.facts.current), "muted"), rank: 2 },
    ],
  }
}

const valueDetails =
  (context: BreakpointsContext) =>
  (path: SelectedPath, columns: number): RowDetails => {
    if (path.rows.length > 1) {
      return nestedDetails(path, "A property", columns)
    }

    return NodeSubject.guards.PauseOnDefects(path.root.node.subject)
      ? settingDetails(context, columns)
      : revealedDetails(context, path, columns)
  }

export const breakpointsDetails: DetailsOf<BreakpointsContext> = (at) =>
  paneDetails({ text: breakpointsText, ...at, rowDetails: valueDetails(at.context) })

export const breakpointsPane = panelPane(breakpointsDetails)
