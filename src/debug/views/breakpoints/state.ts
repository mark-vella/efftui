import * as Array from "effect/Array"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import * as Panel from "@efftui/debug/panel.ts"
import { DefectCheck } from "@efftui/debug/pause.ts"
import { problemText } from "@efftui/debug/problem.ts"
import * as DebugTree from "@efftui/debug/tree.ts"
import { AttachmentGeneration } from "@efftui/debugger/DebugAuthority.ts"
import { SourceLocation } from "@efftui/editor/SourceLocation.ts"

export type Reveal = typeof Reveal.Type

export const Reveal = Schema.Struct({
  location: SourceLocation.pipe(Schema.Option),
  values: Schema.Array(DebugTree.TreeNode),
})

export type BreakpointsModel = typeof BreakpointsModel.Type

export const BreakpointsModel = Schema.Struct({
  ...Panel.PanelModel.fields,
  attachment: AttachmentGeneration.pipe(Schema.Option),
  pauseOnDefects: Schema.Boolean.pipe(Schema.Option),
  /** Whether to turn the setting over once the pane is done with what it does now. */
  toggleRequested: Schema.Boolean,
  reveal: Reveal.pipe(Schema.Option),
})

export type BreakpointsContext = Panel.InSession<BreakpointsModel>

const pauseOnDefectsNode = (enabled: boolean) =>
  DebugTree.node({
    key: "pause-on-defects",
    label: `${enabled ? "☑" : "☐"} Pause debug on defects`,
    detail: "",
    children: DebugTree.leaf,
    subject: DebugTree.NodeSubject.cases.PauseOnDefects.make({}),
  })

export const defectLocation = (context: BreakpointsContext) =>
  Option.flatMap(context.reveal, (defect) => defect.location)

export const locateDefect = (context: BreakpointsContext) =>
  Result.fromOption(defectLocation(context), () => "The pause has no defect location")

export const defectCheck = (model: BreakpointsModel) => {
  const { reveal: maybeReveal, problem: maybeProblem } = model

  return Panel.phaseOf(model.stage) === "unavailable" || (Option.isNone(maybeReveal) && Option.isSome(maybeProblem))
    ? DefectCheck.cases.Failed.make({ problem: problemText(maybeProblem) })
    : Option.match(maybeReveal, {
        onNone: () => DefectCheck.cases.Checking.make({}),
        onSome: (reveal): DefectCheck =>
          Array.isReadonlyArrayNonEmpty(reveal.values)
            ? DefectCheck.cases.Defect.make({ location: reveal.location })
            : DefectCheck.cases.NoDefect.make({}),
      })
}

/** The rows that `context`'s setting and reveal lead to, with the cursor on the row it was on. */
export const rebuilt = (context: BreakpointsContext) => {
  const { pauseOnDefects: maybePauseOnDefects, reveal: maybeReveal } = context
  const values = Option.match(maybeReveal, { onNone: () => [], onSome: (revealed) => revealed.values })
  const roots = [...maybePauseOnDefects.pipe(Option.map(pauseOnDefectsNode), Option.toArray), ...values]

  return {
    pauseOnDefects: maybePauseOnDefects,
    reveal: maybeReveal,
    ...Panel.withTree(
      context,
      DebugTree.withCursorOn({ ...context.tree, roots }, Panel.detailsIdentity(context.tree), context.tree.cursor),
    ),
  }
}

export const toggleOf = (model: BreakpointsModel) =>
  Option.all({ attachmentGeneration: model.attachment, enabled: model.pauseOnDefects }).pipe(
    Option.map((setting) => ({ ...setting, enabled: !setting.enabled })),
  )

export const onPauseOnDefectsRow = (tree: DebugTree.Tree) =>
  Option.exists(DebugTree.cursorRow(tree), (row) => DebugTree.NodeSubject.guards.PauseOnDefects(row.node.subject))

export const detached = {
  ...Panel.clearedPanel,
  attachment: Option.none<AttachmentGeneration>(),
  pauseOnDefects: Option.none<boolean>(),
  toggleRequested: false,
  reveal: Option.none<Reveal>(),
}
