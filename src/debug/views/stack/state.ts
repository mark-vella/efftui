import * as Array from "effect/Array"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import * as Panel from "@efftui/debug/panel.ts"
import * as DebugTree from "@efftui/debug/tree.ts"
import { SpanFrame } from "@efftui/debugger/EffectDebugger.ts"
import { shortLocationLabel } from "@efftui/editor/SourceLocation.ts"

export const spanNode = SpanFrame.$match({
  Span: (span) =>
    DebugTree.node({
      key: `span/${span.spanId}`,
      label: span.name,
      detail: Option.match(span.location, { onNone: () => "", onSome: shortLocationLabel }),
      children: DebugTree.nested(DebugTree.variableNodes(span.attributes, `span/${span.spanId}`)),
      subject: DebugTree.NodeSubject.cases.Span.make({
        spanId: span.spanId,
        traceId: span.traceId,
        location: span.location,
      }),
    }),
  ExternalSpan: (span) =>
    DebugTree.node({
      key: `span/${span.spanId}`,
      label: "external span",
      detail: span.spanId,
      children: DebugTree.leaf,
      subject: DebugTree.NodeSubject.cases.ExternalSpan.make({ spanId: span.spanId, traceId: span.traceId }),
    }),
})

const ignores = (patterns: ReadonlyArray<string>) => (frame: DebugTree.TreeNode) =>
  patterns.some((pattern) => new Bun.Glob(pattern).match(frame.label))

type Frame = { readonly frame: DebugTree.TreeNode; readonly index: number }

const ignoredRun = (run: Array.NonEmptyReadonlyArray<Frame>) =>
  DebugTree.node({
    key: `ignored/${run[0].frame.key}`,
    label: "…ignored…",
    detail: "",
    children: DebugTree.leaf,
    subject: DebugTree.NodeSubject.cases.Ignored.make({ first: run[0].index, count: run.length }),
  })

export const visibleSpans: {
  (
    patterns: ReadonlyArray<string>,
    enabled: boolean,
  ): (frames: ReadonlyArray<DebugTree.TreeNode>) => ReadonlyArray<DebugTree.TreeNode>
  (
    frames: ReadonlyArray<DebugTree.TreeNode>,
    patterns: ReadonlyArray<string>,
    enabled: boolean,
  ): ReadonlyArray<DebugTree.TreeNode>
} = Function.dual(
  3,
  (
    frames: ReadonlyArray<DebugTree.TreeNode>,
    patterns: ReadonlyArray<string>,
    enabled: boolean,
  ): ReadonlyArray<DebugTree.TreeNode> => {
    const ignored = ignores(patterns)

    return enabled
      ? Array.match(
          Array.map(frames, (frame, index): Frame => ({ frame, index })),
          {
            onEmpty: () => [],
            onNonEmpty: (spans) =>
              Array.groupWith(spans, (left, right) => ignored(left.frame) && ignored(right.frame)).map((run) =>
                ignored(run[0].frame) ? ignoredRun(run) : run[0].frame,
              ),
          },
        )
      : frames
  },
)

export type SpanStackModel = typeof SpanStackModel.Type

export const SpanStackModel = Schema.Struct({
  ...Panel.PanelModel.fields,
  frames: Schema.Array(DebugTree.TreeNode),
  ignoreList: Schema.Array(Schema.String),
  ignoreListEnabled: Schema.Boolean,
})

export type SpanStackContext = Panel.InSession<SpanStackModel>

export const locateSpan = (selected: DebugTree.TreeNode) =>
  DebugTree.NodeSubject.guards.Span(selected.subject) && Option.isSome(selected.subject.location)
    ? Result.succeed(selected.subject.location.value)
    : Result.fail(`${selected.label} has no source location`)

/** The frames with the ignore list turned on when it was off, or off when it was on, and the same row selected. */
export const ignoreListToggled = (context: SpanStackContext) => {
  const ignoreListEnabled = !context.ignoreListEnabled
  const roots = visibleSpans(context.frames, context.ignoreList, ignoreListEnabled)
  const maybeKey = Option.map(DebugTree.cursorRow(context.tree), (row) => row.node.key)

  return {
    ignoreListEnabled,
    ...Panel.withTree(context, DebugTree.withCursorOn({ ...context.tree, roots }, maybeKey, context.tree.cursor)),
  }
}
