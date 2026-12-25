import * as Array from "effect/Array"
import * as Option from "effect/Option"

import {
  copied,
  countedNames,
  currentFiberText,
  factsFor,
  fittedSegments,
  fiberFact,
  hint,
  paneDetails,
  prose,
  valueLines,
} from "@efftui/debug/details.ts"
import type { PaneText, SelectedPath } from "@efftui/debug/details.ts"
import { panelPane } from "@efftui/debug/panel.ts"
import type { DetailsOf, PanelContext } from "@efftui/debug/panel.ts"
import { knownChildren, NodeChildren } from "@efftui/debug/tree.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import * as Details from "@efftui/ui/details.ts"
import { firstLine } from "@efftui/ui/display-text.ts"

export const noSourceLocation = "Services have no source location"

export const contextText: PaneText = {
  title: "Selected service",
  things: "services",
  running: "Pause to inspect the services of the paused fiber.",
  empty: () => ({ title: "No services", reason: "the program paused outside any fiber" }),
}

const propertiesOf = (context: PanelContext, path: SelectedPath) =>
  Option.map(
    knownChildren(context.tree, path.selected.node),
    Array.map(({ label }) => label),
  )

const propertiesSummary = (properties: Option.Option<ReadonlyArray<string>>) =>
  Option.match(properties, {
    onNone: () => "properties not loaded",
    onSome: (names) => `${names.length} ${names.length === 1 ? "property" : "properties"}`,
  })

const serviceDetails = (context: PanelContext) => (path: SelectedPath, columns: number) => {
  const { selected } = path
  const properties = propertiesOf(context, path)

  const key = Array.join(
    Array.map(path.rows, ({ node }) => node.label),
    " › ",
  )

  const parent = Array.get(path.rows, path.rows.length - 2)
  const facts = factsFor(["Key", "Props", "Fiber"], columns)

  const intro = Option.match(parent, {
    onNone: () => "A service in the paused fiber's context.",
    onSome: (holder) => `A property of ${holder.node.label}.`,
  })

  return {
    full: [
      Details.title(selected.node.label, "text", copied({ name: "the name", text: selected.node.label })),
      ...prose(intro, columns),
      Details.blank,
      ...facts.whole("Key", key, copied({ name: "the key", text: key })),
      ...Option.match(properties, {
        onNone: () => [Details.fact("Props", "not loaded", Option.none(), "muted")],
        onSome: (names) =>
          facts.whole("Props", countedNames(names), copied({ name: "the properties", text: Array.join(names, ", ") })),
      }),
      fiberFact(context.facts.current),
      ...prose(`${noSourceLocation}.`, columns),
      ...Details.group("Value", valueLines({ name: selected.node.label, text: selected.node.detail, columns })),
      ...Details.group("Actions", [
        ...(NodeChildren.guards.Leaf(selected.node.children)
          ? []
          : [hint({ text: "Expand", command: CommandMap.tree_toggle })]),
        hint({ text: "Copy value", command: CommandMap.value_copy }),
      ]),
    ],
    summary: [
      {
        line: Details.title(fittedSegments([selected.node.label, firstLine(selected.node.detail)], columns)),
        rank: 0,
      },
      {
        line: Details.text(
          fittedSegments([propertiesSummary(properties), currentFiberText(context.facts.current)], columns),
        ),
        rank: 1,
      },
      { line: Details.text(`${noSourceLocation}.`, "muted"), rank: 2 },
    ],
  }
}

export const contextDetails: DetailsOf<PanelContext> = (at) =>
  paneDetails({ text: contextText, ...at, rowDetails: serviceDetails(at.context) })

export const contextPane = panelPane(contextDetails)
