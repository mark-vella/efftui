import * as Array from "effect/Array"
import * as Data from "effect/Data"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"

import { PauseGeneration } from "@efftui/debugger/DebugAuthority.ts"
import * as EffectDebugger from "@efftui/debugger/EffectDebugger.ts"
import { SourceLocation } from "@efftui/editor/SourceLocation.ts"

export type NodeSubject = typeof NodeSubject.Type

export const NodeSubject = Schema.TaggedUnion({
  Value: {},
  Fiber: { fiber: EffectDebugger.FiberRecord },
  Span: { spanId: Schema.String, traceId: Schema.String, location: SourceLocation.pipe(Schema.Option) },
  ExternalSpan: { spanId: Schema.String, traceId: Schema.String },
  Ignored: { first: Schema.Int, count: Schema.Int },
  PauseOnDefects: {},
})

export type TreeNode = {
  readonly key: string
  readonly label: string
  readonly detail: string
  readonly subject: NodeSubject
  readonly children: NodeChildren
}

type TreeNodeEncoded = {
  readonly key: string
  readonly label: string
  readonly detail: string
  readonly subject: typeof NodeSubject.Encoded
  readonly children: Data.TaggedEnum<{
    Leaf: {}
    Nested: { readonly nodes: ReadonlyArray<TreeNodeEncoded> }
    Remote: { readonly objectId: string }
  }>
}

const TreeNodeRef = Schema.suspend((): Schema.Codec<TreeNode, TreeNodeEncoded> => TreeNode)

export type NodeChildren = typeof NodeChildren.Type

export const NodeChildren = Schema.TaggedUnion({
  Leaf: {},
  Nested: { nodes: Schema.Array(TreeNodeRef) },
  Remote: { objectId: EffectDebugger.RemoteObjectId },
})

export const TreeNode: Schema.Codec<TreeNode, TreeNodeEncoded> = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  detail: Schema.String,
  subject: NodeSubject,
  children: NodeChildren,
})

export type Tree = typeof Tree.Type

export const Tree = Schema.Struct({
  roots: Schema.Array(TreeNodeRef),
  expanded: Schema.Array(Schema.String),
  loaded: Schema.Record(Schema.String, Schema.Array(TreeNodeRef)),
  cursor: Schema.Int,
})

export const RemoteNodeRequest = Schema.Struct({
  key: Schema.String,
  objectId: EffectDebugger.RemoteObjectId,
  pauseGeneration: PauseGeneration,
})

export type TreeRow = {
  readonly node: TreeNode
  readonly depth: number
  readonly expandable: boolean
  readonly expanded: boolean
}

export const emptyTree: Tree = { roots: [], expanded: [], loaded: {}, cursor: 0 }

export const treeOf = (roots: ReadonlyArray<TreeNode>): Tree => ({ ...emptyTree, roots })

export const leaf = NodeChildren.cases.Leaf.make({})

type NodeParts = {
  readonly key: string
  readonly label: string
  readonly detail: string
  readonly children?: NodeChildren
  readonly subject?: NodeSubject
}

export const node = (parts: NodeParts): TreeNode => ({
  children: leaf,
  subject: NodeSubject.cases.Value.make({}),
  ...parts,
})

export const nested = (nodes: ReadonlyArray<TreeNode>) =>
  Array.match(nodes, {
    onEmpty: () => leaf,
    onNonEmpty: (children) => NodeChildren.cases.Nested.make({ nodes: children }),
  })

const variableNode = (key: string, variable: EffectDebugger.Variable) =>
  EffectDebugger.RemoteValue.$match(variable.value, {
    Primitive: (primitive) => node({ key, label: variable.name, detail: primitive.display }),
    Reference: (reference) =>
      node({
        key,
        label: variable.name,
        detail: reference.display,
        children: NodeChildren.cases.Remote.make({ objectId: reference.objectId }),
      }),
  })

export const variableNodes: {
  (parentKey: string): (variables: ReadonlyArray<EffectDebugger.Variable>) => ReadonlyArray<TreeNode>
  (variables: ReadonlyArray<EffectDebugger.Variable>, parentKey: string): ReadonlyArray<TreeNode>
} = Function.dual(
  2,
  (variables: ReadonlyArray<EffectDebugger.Variable>, parentKey: string): ReadonlyArray<TreeNode> => {
    const [, nodes] = Array.mapAccum(variables, Record.empty<string, number>(), (seen, variable) => {
      const occurrence =
        Function.pipe(
          seen,
          Record.get(variable.name),
          Option.getOrElse(() => 0),
        ) + 1

      const suffix = occurrence === 1 ? "" : `#${occurrence}`

      return [
        Record.set(seen, variable.name, occurrence),
        variableNode(`${parentKey}/${variable.name.length}:${variable.name}${suffix}`, variable),
      ] as const
    })

    return nodes
  },
)

export const knownChildren: {
  (parent: TreeNode): (tree: Tree) => Option.Option<ReadonlyArray<TreeNode>>
  (tree: Tree, parent: TreeNode): Option.Option<ReadonlyArray<TreeNode>>
} = Function.dual(2, (tree: Tree, parent: TreeNode): Option.Option<ReadonlyArray<TreeNode>> =>
  NodeChildren.match(parent.children, {
    Leaf: () => Option.some([]),
    Nested: (children) => Option.some(children.nodes),
    Remote: () => Record.get(tree.loaded, parent.key),
  }),
)

const childrenOf = (tree: Tree, parent: TreeNode): ReadonlyArray<TreeNode> =>
  knownChildren(tree, parent).pipe(Option.getOrElse(() => []))

const rowsFrom = (tree: Tree, parent: TreeNode, depth: number): ReadonlyArray<TreeRow> => {
  const expanded = Array.contains(tree.expanded, parent.key)
  const row = { node: parent, depth, expandable: !NodeChildren.guards.Leaf(parent.children), expanded }

  return expanded
    ? [row, ...Array.flatMap(childrenOf(tree, parent), (child) => rowsFrom(tree, child, depth + 1))]
    : [row]
}

export const visibleRows = (tree: Tree): ReadonlyArray<TreeRow> =>
  Array.flatMap(tree.roots, (root) => rowsFrom(tree, root, 0))

export const cursorRow = (tree: Tree): Option.Option<TreeRow> => Array.get(visibleRows(tree), tree.cursor)

export const cursorPath = (tree: Tree): ReadonlyArray<TreeRow> => {
  const rows = visibleRows(tree)

  return Option.match(Array.get(rows, tree.cursor), {
    onNone: () => [],
    onSome: (selected) =>
      Function.pipe(
        rows,
        Array.take(tree.cursor),
        Array.reverse,
        Array.reduce(Array.of(selected), (path, row) =>
          row.depth < Array.headNonEmpty(path).depth ? Array.prepend(path, row) : path,
        ),
      ),
  })
}

export const moveCursor: {
  (offset: number): (tree: Tree) => Tree
  (tree: Tree, offset: number): Tree
} = Function.dual(2, (tree: Tree, offset: number): Tree => ({
  ...tree,
  cursor: Number.clamp(tree.cursor + offset, { minimum: 0, maximum: Number.max(visibleRows(tree).length - 1, 0) }),
}))

export const withCursorOn: {
  (maybeKey: Option.Option<string>, fallback: number): (tree: Tree) => Tree
  (tree: Tree, maybeKey: Option.Option<string>, fallback: number): Tree
} = Function.dual(3, (tree: Tree, maybeKey: Option.Option<string>, fallback: number): Tree => {
  const rows = visibleRows(tree)

  return moveCursor(
    {
      ...tree,
      cursor: maybeKey.pipe(
        Option.flatMap((wanted) => Array.findFirstIndex(rows, (row) => row.node.key === wanted)),
        Option.getOrElse(() => fallback),
      ),
    },
    0,
  )
})

export type Toggle = Data.TaggedEnum<{
  Collapse: { readonly tree: Tree }
  Expand: { readonly tree: Tree }
  Load: { readonly key: string; readonly objectId: EffectDebugger.RemoteObjectId }
  Nothing: {}
}>

export const Toggle = Data.taggedEnum<Toggle>()

const withExpanded = (tree: Tree, key: string): Tree => ({ ...tree, expanded: Array.append(tree.expanded, key) })

export const toggleAtCursor = (tree: Tree): Toggle =>
  Option.match(cursorRow(tree), {
    onNone: () => Toggle.Nothing(),
    onSome: (treeRow) =>
      treeRow.expanded
        ? Toggle.Collapse({
            tree: { ...tree, expanded: Array.filter(tree.expanded, (key) => key !== treeRow.node.key) },
          })
        : NodeChildren.match(treeRow.node.children, {
            Leaf: () => Toggle.Nothing(),
            Nested: () => Toggle.Expand({ tree: withExpanded(tree, treeRow.node.key) }),
            Remote: (remote) =>
              Record.has(tree.loaded, treeRow.node.key)
                ? Toggle.Expand({ tree: withExpanded(tree, treeRow.node.key) })
                : Toggle.Load({ key: treeRow.node.key, objectId: remote.objectId }),
          }),
  })

export const withLoaded: {
  (key: string, children: ReadonlyArray<TreeNode>): (tree: Tree) => Tree
  (tree: Tree, key: string, children: ReadonlyArray<TreeNode>): Tree
} = Function.dual(3, (tree: Tree, key: string, children: ReadonlyArray<TreeNode>): Tree =>
  withExpanded({ ...tree, loaded: Record.set(tree.loaded, key, children) }, key),
)
