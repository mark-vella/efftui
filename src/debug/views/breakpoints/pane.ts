import * as Option from "effect/Option"

import * as DebugDetails from "@efftui/debug/details.ts"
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
  Option.flatMap(context.reveal, (defect) => defect.location)

export const breakpointsText: DebugDetails.PaneText = {
  title: "Selected value",
  things: "values",
  running: "Pause on a defect to inspect the value it carried.",
  empty: () => ({ title: "Nothing to reveal", reason: "the program's pause on defects setting is not read yet" }),
}

const settingText = (maybeSetting: Option.Option<boolean>) =>
  Option.match(maybeSetting, { onNone: () => "unknown", onSome: (enabled) => (enabled ? "on" : "off") })

const thisPause = PauseNotice.match({
  Detached: () => "no session",
  Attaching: () => "no session",
  Running: () => "running",
  Reading: () => "reading…",
  Defect: (defect) => `a defect at ${DebugDetails.shortLocation(defect.location)}`,
  Stopped: (stopped) => `no defect · paused (${stopped.reason})`,
  Unchecked: (unchecked) => `unknown, the defect check failed · paused (${unchecked.reason})`,
  Detaching: () => "no session",
  Failed: () => "no session",
})

const pauseLocation = PauseNotice.match({
  Detached: () => Option.none<SourceLocation>(),
  Attaching: () => Option.none<SourceLocation>(),
  Running: () => Option.none<SourceLocation>(),
  Reading: () => Option.none<SourceLocation>(),
  Defect: (defect) => defect.location,
  Stopped: (stopped) => stopped.location,
  Unchecked: (unchecked) => unchecked.location,
  Detaching: () => Option.none<SourceLocation>(),
  Failed: () => Option.none<SourceLocation>(),
})

const settingDetails = (context: BreakpointsContext, columns: number): DebugDetails.RowDetails => {
  const setting = settingText(context.pauseOnDefects)
  const pause = thisPause(context.facts.notice)
  const facts = DebugDetails.factsFor(["Setting", "Pause", "Location"], columns)

  return {
    full: [
      Details.title("Pause on defects"),
      ...DebugDetails.prose(
        "Pauses the program where an Effect fiber dies with a defect, once per defect. The setting is the program's own: every session shares it, and detaching turns it off.",
        columns,
      ),
      Details.blank,
      Details.fact("Setting", setting),
      ...facts.whole("Pause", pause),
      ...pauseLocation(context.facts.notice).pipe(
        Option.map((where) => facts.location("Location", where)),
        Option.toArray,
      ),
      ...Details.group("Actions", [
        DebugDetails.hint({ text: "Toggle", command: CommandMap.tree_toggle }),
        DebugDetails.hint({ text: "Toggle anywhere", command: CommandMap.debug_pause_on_defects }),
      ]),
    ],
    summary: [
      { line: Details.title(`Pause on defects · ${setting}`), rank: 0 },
      { line: Details.text(DebugDetails.fittedSegments([`this pause: ${pause}`], columns)), rank: 1 },
      { line: DebugDetails.hint({ text: "Toggle anywhere", command: CommandMap.debug_pause_on_defects }), rank: 2 },
    ],
  }
}

const revealedLabels = ["Location", "Fiber", "Pause on"]

const revealedDetails = (
  context: BreakpointsContext,
  path: DebugDetails.SelectedPath,
  columns: number,
): DebugDetails.RowDetails => {
  const { node: value } = path.selected
  const maybeLocation = defectLocation(context)
  const setting = settingText(context.pauseOnDefects)
  const facts = DebugDetails.factsFor(revealedLabels, columns)

  return {
    full: [
      Details.title(value.label, "text", DebugDetails.copied({ name: "the name", text: value.label })),
      ...DebugDetails.prose("The value the defect carried, revealed where it was raised.", columns),
      Details.blank,
      Option.match(maybeLocation, {
        onNone: () => Details.fact("Location", "unknown", Option.none(), "muted"),
        onSome: (raised) => facts.location("Location", raised),
      }),
      DebugDetails.fiberFact(context.facts.current),
      Details.fact("Pause on", `defects ${setting}`),
      ...Details.group("Value", DebugDetails.valueLines({ name: value.label, text: value.detail, columns })),
      ...Details.group("Actions", [
        ...(NodeChildren.guards.Leaf(value.children)
          ? []
          : [DebugDetails.hint({ text: "Expand", command: CommandMap.tree_toggle })]),
        ...(Option.isSome(maybeLocation)
          ? [DebugDetails.hint({ text: "Open source", command: CommandMap.location_reveal })]
          : []),
        DebugDetails.hint({ text: "Copy value", command: CommandMap.value_copy }),
      ]),
    ],
    summary: [
      { line: Details.title(DebugDetails.fittedSegments([value.label, firstLine(value.detail)], columns)), rank: 0 },
      {
        line: Details.text(
          DebugDetails.fittedSegments(
            [`raised at ${DebugDetails.shortLocation(maybeLocation)}`, `pause on defects ${setting}`],
            columns,
          ),
        ),
        rank: 1,
      },
      { line: Details.text(DebugDetails.currentFiberText(context.facts.current), "muted"), rank: 2 },
    ],
  }
}

const valueDetails =
  (context: BreakpointsContext) =>
  (path: DebugDetails.SelectedPath, columns: number): DebugDetails.RowDetails => {
    if (path.rows.length > 1) {
      return DebugDetails.nestedDetails(path, "A property", columns)
    }

    return NodeSubject.guards.PauseOnDefects(path.root.node.subject)
      ? settingDetails(context, columns)
      : revealedDetails(context, path, columns)
  }

export const breakpointsDetails: DetailsOf<BreakpointsContext> = (at) =>
  DebugDetails.paneDetails({ text: breakpointsText, ...at, rowDetails: valueDetails(at.context) })

export const breakpointsPane = panelPane(breakpointsDetails)
