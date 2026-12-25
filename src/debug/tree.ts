import * as Array from "effect/Array"
import * as Data from "effect/Data"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Record from "effect/Record"
import * as Schema from "effect/Schema"

import { PauseGeneration } from "@efftui/debugger/DebugAuthority.ts"
import { FiberRecord, RemoteObjectId, RemoteValue } from "@efftui/debugger/EffectDebugger.ts"
import type { Variable } from "@efftui/debugger/EffectDebugger.ts"
import { SourceLocation } from "@efftui/editor/SourceLocation.ts"

export const NodeSubject = Schema.TaggedUnion({
  Value: {},
  Fiber: { fiber: FiberRecord },
  Span: { spanId: Schema.String, traceId: Schema.String, location: Schema.Option(SourceLocation) },
  ExternalSpan: { spanId: Schema.String, traceId: Schema.String },
  Ignored: { first: Schema.Int, count: Schema.Int },
  PauseOnDefects: {},
})

export type NodeSubject = typeof NodeSubject.Type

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

export const NodeChildren = Schema.TaggedUnion({
  Leaf: {},
  Nested: { nodes: Schema.Array(TreeNodeRef) },
  Remote: { objectId: RemoteObjectId },
})

export type NodeChildren = typeof NodeChildren.Type

export const TreeNode: Schema.Codec<TreeNode, TreeNodeEncoded> = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  detail: Schema.String,
  subject: NodeSubject,
  children: NodeChildren,
})

export const Tree = Schema.Struct({
  roots: Schema.Array(TreeNodeRef),
  expanded: Schema.Array(Schema.String),
  loaded: Schema.Record(Schema.String, Schema.Array(TreeNodeRef)),
  cursor: Schema.Int,
})

export type Tree = typeof Tree.Type

export const RemoteNodeRequest = Schema.Struct({
  key: Schema.String,
  objectId: RemoteObjectId,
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

const variableNode = (key: string, variable: Variable) =>
  RemoteValue.$match(variable.value, {
    Primitive: ({ display }) => node({ key, label: variable.name, detail: display }),
    Reference: ({ display, objectId }) =>
      node({ key, label: variable.name, detail: display, children: NodeChildren.cases.Remote.make({ objectId }) }),
  })

export const variableNodes: {
  (parentKey: string): (variables: ReadonlyArray<Variable>) => ReadonlyArray<TreeNode>
  (variables: ReadonlyArray<Variable>, parentKey: string): ReadonlyArray<TreeNode>
} = Function.dual(2, (variables: ReadonlyArray<Variable>, parentKey: string): ReadonlyArray<TreeNode> => {
  const [, nodes] = Array.mapAccum(variables, Record.empty<string, number>(), (seen, variable) => {
    const occurrence = Option.getOrElse(Record.get(seen, variable.name), () => 0) + 1
    const suffix = occurrence === 1 ? "" : `#${occurrence}`

    return [
      Record.set(seen, variable.name, occurrence),
      variableNode(`${parentKey}/${variable.name.length}:${variable.name}${suffix}`, variable),
    ] as const
  })

  return nodes
})

export const knownChildren: {
  (parent: TreeNode): (tree: Tree) => Option.Option<ReadonlyArray<TreeNode>>
  (tree: Tree, parent: TreeNode): Option.Option<ReadonlyArray<TreeNode>>
} = Function.dual(2, (tree: Tree, parent: TreeNode): Option.Option<ReadonlyArray<TreeNode>> =>
  NodeChildren.match(parent.children, {
    Leaf: () => Option.some([]),
    Nested: ({ nodes }) => Option.some(nodes),
    Remote: () => Record.get(tree.loaded, parent.key),
  }),
)

const childrenOf = (tree: Tree, parent: TreeNode): ReadonlyArray<TreeNode> =>
  Option.getOrElse(knownChildren(tree, parent), () => [])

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
      Array.reduce(Array.reverse(Array.take(rows, tree.cursor)), Array.of(selected), (path, row) =>
        row.depth < Array.headNonEmpty(path).depth ? Array.prepend(path, row) : path,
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
  (key: Option.Option<string>, fallback: number): (tree: Tree) => Tree
  (tree: Tree, key: Option.Option<string>, fallback: number): Tree
} = Function.dual(3, (tree: Tree, key: Option.Option<string>, fallback: number): Tree => {
  const rows = visibleRows(tree)

  return moveCursor(
    {
      ...tree,
      cursor: key.pipe(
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
  Load: { readonly key: string; readonly objectId: RemoteObjectId }
  Nothing: {}
}>

export const Toggle = Data.taggedEnum<Toggle>()

const withExpanded = (tree: Tree, key: string): Tree => ({ ...tree, expanded: Array.append(tree.expanded, key) })

export const toggleAtCursor = (tree: Tree): Toggle =>
  Option.match(cursorRow(tree), {
    onNone: (): Toggle => Toggle.Nothing(),
    onSome: ({ node: target, expanded }): Toggle =>
      expanded
        ? Toggle.Collapse({ tree: { ...tree, expanded: Array.filter(tree.expanded, (key) => key !== target.key) } })
        : NodeChildren.match(target.children, {
            Leaf: (): Toggle => Toggle.Nothing(),
            Nested: (): Toggle => Toggle.Expand({ tree: withExpanded(tree, target.key) }),
            Remote: ({ objectId }): Toggle =>
              Record.has(tree.loaded, target.key)
                ? Toggle.Expand({ tree: withExpanded(tree, target.key) })
                : Toggle.Load({ key: target.key, objectId }),
          }),
  })

export const withLoaded: {
  (key: string, children: ReadonlyArray<TreeNode>): (tree: Tree) => Tree
  (tree: Tree, key: string, children: ReadonlyArray<TreeNode>): Tree
} = Function.dual(3, (tree: Tree, key: string, children: ReadonlyArray<TreeNode>): Tree =>
  withExpanded({ ...tree, loaded: Record.set(tree.loaded, key, children) }, key),
)
