import * as Array from "effect/Array"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Option from "effect/Option"

import {
  copied,
  countedNames,
  factsFor,
  fittedSegments,
  hint,
  isDefect,
  nestedDetails,
  paneDetails,
  prose,
  shortLocation,
} from "@efftui/debug/details.ts"
import type { PaneText, RowDetails, SelectedPath } from "@efftui/debug/details.ts"
import { panelPane } from "@efftui/debug/panel.ts"
import type { DetailsOf, PanelContext } from "@efftui/debug/panel.ts"
import { NodeSubject } from "@efftui/debug/tree.ts"
import type { TreeNode } from "@efftui/debug/tree.ts"
import type { FiberRecord } from "@efftui/debugger/EffectDebugger.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import * as Details from "@efftui/ui/details.ts"

export const firstSeen = (fiber: FiberRecord) =>
  DateTime.formatLocal(fiber.firstSeenAt, { dateStyle: "medium", timeStyle: "long" })

export const fiberOf = (target: TreeNode) =>
  NodeSubject.match(target.subject, {
    Fiber: ({ fiber }) => Option.some(fiber),
    Value: () => Option.none(),
    Span: () => Option.none(),
    ExternalSpan: () => Option.none(),
    Ignored: () => Option.none(),
    PauseOnDefects: () => Option.none(),
  })

export const fibersText: PaneText = {
  title: "Selected fiber",
  things: "fibers",
  running: "Pause to inspect the fibers the debugger tracks.",
  empty: () => ({ title: "No tracked fibers", reason: "the debugger tracks the fibers it sees run after it attaches" }),
}

const fiberLabels = ["Span", "Location", "Children", "Seen for", "Seen at"]

const childCount = (count: number) => `${count} ${count === 1 ? "child" : "children"}`

const fiberIntro = (context: PanelContext, fiber: FiberRecord) => {
  if (!fiber.current) {
    return "A fiber the debugger tracks."
  }

  return isDefect(context.facts.notice) ? "The fiber that raised the defect." : "The fiber running at the pause."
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

const childNames = (context: PanelContext, fiber: FiberRecord) => {
  const tracked = Array.map(Array.getSomes(Array.map(context.tree.roots, fiberOf)), ({ id }) => id)

  return Array.map(fiber.children, (id) => (Array.contains(tracked, id) ? `Fiber#${id}` : `Fiber#${id} (not tracked)`))
}

const recordDetails = (context: PanelContext, path: SelectedPath, fiber: FiberRecord, columns: number): RowDetails => {
  const label = path.selected.node.label
  const children = childNames(context, fiber)
  const span = Option.getOrElse(fiber.span, () => "none")
  const seenFor = Duration.format(fiber.seenFor)
  const facts = factsFor(fiberLabels, columns)

  return {
    full: [
      Details.title(label, "text", copied({ name: "the fiber", text: `Fiber#${fiber.id}` })),
      ...prose(fiberIntro(context, fiber), columns),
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
        countedNames(children),
        copied({ name: "the children", text: Array.join(children, ", ") }),
      ),
      Details.fact("Seen for", seenFor),
      ...facts.whole("Seen at", firstSeen(fiber)),
      ...prose(interruptionProse(fiber), columns),
      ...prose("Seen for is wall-clock time since the debugger first saw the fiber run, pauses included.", columns),
      ...Details.group("Actions", [
        hint({ text: "Interrupt", command: CommandMap.fiber_interrupt }),
        ...(Option.isSome(fiber.location) ? [hint({ text: "Open source", command: CommandMap.location_reveal })] : []),
        hint({ text: "Expand", command: CommandMap.tree_toggle }),
      ]),
    ],
    summary: [
      { line: Details.title(fittedSegments([label, Option.getOrElse(fiber.span, () => "no span")], columns)), rank: 0 },
      {
        line: Details.text(
          fittedSegments([shortLocation(fiber.location), `seen for ${seenFor}`, childCount(children.length)], columns),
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
  (context: PanelContext) =>
  (path: SelectedPath, columns: number): RowDetails =>
    Option.match(fiberOf(path.selected.node), {
      onNone: () => nestedDetails(path, "Listed under", columns),
      onSome: (fiber) => recordDetails(context, path, fiber, columns),
    })

export const fibersDetails: DetailsOf<PanelContext> = (at) =>
  paneDetails({ text: fibersText, ...at, rowDetails: fiberDetails(at.context) })

export const fibersPane = panelPane(fibersDetails)
