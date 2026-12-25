import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Struct from "effect/Struct"

import * as Panel from "@efftui/debug/panel.ts"
import * as DebugTree from "@efftui/debug/tree.ts"
import type { FiberInfo } from "@efftui/debugger/EffectDebugger.ts"

import { fiberOf, firstSeen } from "./pane.ts"

const fiberLabel = (fiber: FiberInfo) =>
  Array.join(
    [
      `Fiber#${fiber.id}`,
      fiber.interrupted ? " (interrupting)" : "",
      fiber.interruptible ? "" : " (uninterruptible)",
      fiber.current ? " (current)" : "",
    ],
    "",
  )

const metadataNodes = (key: string, fiber: FiberInfo) => [
  DebugTree.node({ key: `${key}/first-seen`, label: "First Seen", detail: firstSeen(fiber) }),
  DebugTree.node({ key: `${key}/seen-for`, label: "Seen For", detail: Duration.format(fiber.seenFor) }),
  DebugTree.node({ key: `${key}/interruptible`, label: "Interruptible", detail: String(fiber.interruptible) }),
  DebugTree.node({ key: `${key}/interrupted`, label: "Interrupted", detail: String(fiber.interrupted) }),
]

const fiberNode =
  (fibers: ReadonlyArray<FiberInfo>, parentKey: string) =>
  (fiber: FiberInfo): DebugTree.TreeNode => {
    const key = `${parentKey}/fiber/${fiber.id}`
    const children = Array.filter(fibers, (candidate) => Array.contains(fiber.children, candidate.id))

    return DebugTree.node({
      key,
      label: fiberLabel(fiber),
      detail: Option.getOrElse(fiber.span, () => ""),
      children: DebugTree.nested([
        ...metadataNodes(key, fiber),
        ...DebugTree.variableNodes(fiber.attributes, `${key}/attributes`),
        ...Array.map(children, fiberNode(fibers, key)),
      ]),
      subject: DebugTree.NodeSubject.cases.Fiber.make({ fiber: Struct.omit(fiber, ["attributes"]) }),
    })
  }

export const fiberNodes = (fibers: ReadonlyArray<FiberInfo>) => Array.map(fibers, fiberNode(fibers, "fibers"))

export const fiberAtCursor = (context: Panel.PanelContext) =>
  Option.all({
    id: DebugTree.cursorRow(context.tree).pipe(
      Option.flatMap((row) => fiberOf(row.node)),
      Option.map((fiber) => fiber.id),
    ),
    pause: context.pause,
  })

export const locateFiber = (selected: DebugTree.TreeNode) =>
  Option.match(fiberOf(selected), {
    onNone: () => Result.fail(`${selected.label} has no source location`),
    onSome: (fiber) => Result.fromOption(fiber.location, () => `${selected.label} is in no span with a location`),
  })

const currentKey = (roots: ReadonlyArray<DebugTree.TreeNode>) =>
  Function.pipe(
    roots,
    Array.findFirst((root) => Option.exists(fiberOf(root), (fiber) => fiber.current)),
    Option.map((root) => root.key),
  )

type Recaptured = Pick<Panel.PanelContext, "tree" | "details">

/** A new capture under the rows that were expanded and selected. The first one selects the current fiber. */
export const recaptured: {
  (roots: ReadonlyArray<DebugTree.TreeNode>): (context: Panel.PanelContext) => Recaptured
  (context: Panel.PanelContext, roots: ReadonlyArray<DebugTree.TreeNode>): Recaptured
} = Function.dual(2, (context: Panel.PanelContext, roots: ReadonlyArray<DebugTree.TreeNode>): Recaptured => {
  const tree = { ...DebugTree.treeOf(roots), expanded: context.tree.expanded }

  return Panel.withTree(
    context,
    Option.match(Panel.detailsIdentity(context.tree), {
      onNone: () => DebugTree.withCursorOn(tree, currentKey(roots), 0),
      onSome: (key) => DebugTree.withCursorOn(tree, Option.some(key), context.tree.cursor),
    }),
  )
})
