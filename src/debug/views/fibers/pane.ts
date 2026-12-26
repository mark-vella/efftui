import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Function from "effect/Function"
import * as Option from "effect/Option"

import * as DebugDetails from "@efftui/debug/details.ts"
import * as Panel from "@efftui/debug/panel.ts"
import { NodeSubject } from "@efftui/debug/tree.ts"
import type { TreeNode } from "@efftui/debug/tree.ts"
import type { FiberRecord } from "@efftui/debugger/EffectDebugger.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import * as Details from "@efftui/ui/details.ts"

export const firstSeen = (fiber: FiberRecord) =>
  DateTime.formatLocal(fiber.firstSeenAt, { dateStyle: "medium", timeStyle: "long" })

export const fiberOf = (target: TreeNode) =>
  NodeSubject.match(target.subject, {
    Fiber: (fiber) => Option.some(fiber.fiber),
    Value: () => Option.none(),
    Span: () => Option.none(),
    ExternalSpan: () => Option.none(),
    Ignored: () => Option.none(),
    PauseOnDefects: () => Option.none(),
  })

export const fibersText: DebugDetails.PaneText = {
  title: "Selected fiber",
  things: "fibers",
  running: "Pause to inspect the fibers the debugger tracks.",
  empty: () => ({ title: "No tracked fibers", reason: "the debugger tracks the fibers it sees run after it attaches" }),
}

const fiberLabels = ["Span", "Location", "Children", "Seen for", "Seen at"]

const childCount = (count: number) => `${count} ${count === 1 ? "child" : "children"}`

const fiberIntro = (context: Panel.PanelContext, fiber: FiberRecord) => {
  if (!fiber.current) {
    return "A fiber the debugger tracks."
  }

  return DebugDetails.isDefect(context.facts.notice)
    ? "The fiber that raised the defect."
    : "The fiber running at the pause."
}

const interruptionProse = (fiber: FiberRecord) => {
  if (fiber.interrupted) {
    return "Interruption requested; it takes effect once the program runs on."
  }

  return fiber.interruptible
    ? "Interruptible, and no interruption requested."
    : "Uninterruptible: an interruption waits until it allows one."
}

const interruptionText = (fiber: FiberRecord) => {
  if (fiber.interrupted) {
    return "interruption requested"
  }

  return fiber.interruptible ? "interruptible" : "uninterruptible"
}

const childNames = (context: Panel.PanelContext, fiber: FiberRecord) => {
  const tracked = Function.pipe(
    context.tree.roots,
    Array.map(fiberOf),
    Array.getSomes,
    Array.map((member) => member.id),
  )

  return Array.map(fiber.children, (id) => (Array.contains(tracked, id) ? `Fiber#${id}` : `Fiber#${id} (not tracked)`))
}

const recordDetails = (
  context: Panel.PanelContext,
  path: DebugDetails.SelectedPath,
  fiber: FiberRecord,
  columns: number,
): DebugDetails.RowDetails => {
  const label = path.selected.node.label
  const children = childNames(context, fiber)
  const span = Option.getOrElse(fiber.span, () => "none")
  const seenFor = Duration.format(fiber.seenFor)
  const facts = DebugDetails.factsFor(fiberLabels, columns)

  return {
    full: [
      Details.title(label, "text", DebugDetails.copied({ name: "the fiber", text: `Fiber#${fiber.id}` })),
      ...DebugDetails.prose(fiberIntro(context, fiber), columns),
      Details.blank,
      ...facts.whole(
        "Span",
        span,
        Option.map(fiber.span, (name) => ({ name: "the span name", text: name })),
      ),
      Option.match(fiber.location, {
        onNone: () => Details.fact("Location", "none", Option.none(), "muted"),
        onSome: (location) => facts.location("Location", location),
      }),
      ...facts.whole(
        "Children",
        DebugDetails.countedNames(children),
        DebugDetails.copied({ name: "the children", text: Array.join(children, ", ") }),
      ),
      Details.fact("Seen for", seenFor),
      ...facts.whole("Seen at", firstSeen(fiber)),
      ...DebugDetails.prose(interruptionProse(fiber), columns),
      ...DebugDetails.prose(
        "Seen for is wall-clock time since the debugger first saw the fiber run, pauses included.",
        columns,
      ),
      ...Details.group("Actions", [
        DebugDetails.hint({ text: "Interrupt", command: CommandMap.fiber_interrupt }),
        ...(Option.isSome(fiber.location)
          ? [DebugDetails.hint({ text: "Open source", command: CommandMap.location_reveal })]
          : []),
        DebugDetails.hint({ text: "Expand", command: CommandMap.tree_toggle }),
      ]),
    ],
    summary: [
      {
        line: Details.title(
          DebugDetails.fittedSegments([label, Option.getOrElse(fiber.span, () => "no span")], columns),
        ),
        rank: 0,
      },
      {
        line: Details.text(
          DebugDetails.fittedSegments(
            [DebugDetails.shortLocation(fiber.location), `seen for ${seenFor}`, childCount(children.length)],
            columns,
          ),
        ),
        rank: 1,
      },
      {
        line: Details.text(interruptionText(fiber), "muted"),
        rank: 2,
      },
    ],
  }
}

const fiberDetails =
  (context: Panel.PanelContext) =>
  (path: DebugDetails.SelectedPath, columns: number): DebugDetails.RowDetails =>
    Option.match(fiberOf(path.selected.node), {
      onNone: () => DebugDetails.nestedDetails(path, "Listed under", columns),
      onSome: (fiber) => recordDetails(context, path, fiber, columns),
    })

export const fibersDetails: Panel.DetailsOf<Panel.PanelContext> = (at) =>
  DebugDetails.paneDetails({ text: fibersText, ...at, rowDetails: fiberDetails(at.context) })

export const fibersPane = Panel.panelPane(fibersDetails)
