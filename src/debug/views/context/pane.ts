import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"

import * as DebugDetails from "@efftui/debug/details.ts"
import * as Panel from "@efftui/debug/panel.ts"
import { knownChildren, NodeChildren } from "@efftui/debug/tree.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import * as Details from "@efftui/ui/details.ts"
import { firstLine } from "@efftui/ui/display-text.ts"

export const noSourceLocation = "Services have no source location"

export const contextText: DebugDetails.PaneText = {
  title: "Selected service",
  things: "services",
  running: "Pause to inspect the services of the paused fiber.",
  empty: () => ({ title: "No services", reason: "the program paused outside any fiber" }),
}

const propertiesOf = (context: Panel.PanelContext, path: DebugDetails.SelectedPath) =>
  Option.map(
    knownChildren(context.tree, path.selected.node),
    Array.map((treeNode) => treeNode.label),
  )

const propertiesSummary = (maybeProperties: Option.Option<ReadonlyArray<string>>) =>
  Option.match(maybeProperties, {
    onNone: () => "properties not loaded",
    onSome: (names) => `${names.length} ${names.length === 1 ? "property" : "properties"}`,
  })

const serviceDetails = (context: Panel.PanelContext) => (path: DebugDetails.SelectedPath, columns: number) => {
  const { selected } = path
  const maybeProperties = propertiesOf(context, path)

  const key = Function.pipe(
    path.rows,
    Array.map((treeRow) => treeRow.node.label),
    Array.join(" › "),
  )

  const maybeParent = Array.get(path.rows, path.rows.length - 2)
  const facts = DebugDetails.factsFor(["Key", "Props", "Fiber"], columns)

  const intro = Option.match(maybeParent, {
    onNone: () => "A service in the paused fiber's context.",
    onSome: (holder) => `A property of ${holder.node.label}.`,
  })

  return {
    full: [
      Details.title(selected.node.label, "text", DebugDetails.copied({ name: "the name", text: selected.node.label })),
      ...DebugDetails.prose(intro, columns),
      Details.blank,
      ...facts.whole("Key", key, DebugDetails.copied({ name: "the key", text: key })),
      ...Option.match(maybeProperties, {
        onNone: () => [Details.fact("Props", "not loaded", Option.none(), "muted")],
        onSome: (names) =>
          facts.whole(
            "Props",
            DebugDetails.countedNames(names),
            DebugDetails.copied({ name: "the properties", text: Array.join(names, ", ") }),
          ),
      }),
      DebugDetails.fiberFact(context.facts.current),
      ...DebugDetails.prose(`${noSourceLocation}.`, columns),
      ...Details.group(
        "Value",
        DebugDetails.valueLines({ name: selected.node.label, text: selected.node.detail, columns }),
      ),
      ...Details.group("Actions", [
        ...(NodeChildren.guards.Leaf(selected.node.children)
          ? []
          : [DebugDetails.hint({ text: "Expand", command: CommandMap.tree_toggle })]),
        DebugDetails.hint({ text: "Copy value", command: CommandMap.value_copy }),
      ]),
    ],
    summary: [
      {
        line: Details.title(
          DebugDetails.fittedSegments([selected.node.label, firstLine(selected.node.detail)], columns),
        ),
        rank: 0,
      },
      {
        line: Details.text(
          DebugDetails.fittedSegments(
            [propertiesSummary(maybeProperties), DebugDetails.currentFiberText(context.facts.current)],
            columns,
          ),
        ),
        rank: 1,
      },
      { line: Details.text(`${noSourceLocation}.`, "muted"), rank: 2 },
    ],
  }
}

export const contextDetails: Panel.DetailsOf<Panel.PanelContext> = (at) =>
  DebugDetails.paneDetails({ text: contextText, ...at, rowDetails: serviceDetails(at.context) })

export const contextPane = Panel.panelPane(contextDetails)
