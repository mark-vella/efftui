import * as Array from "effect/Array"
import * as BigInt from "effect/BigInt"
import * as Duration from "effect/Duration"
import * as Equivalence from "effect/Equivalence"
import * as Exit from "effect/Exit"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Order from "effect/Order"
import * as Record from "effect/Record"
import * as String from "effect/String"

import { uncovered, unionLength } from "@efftui/tracer/Intervals.ts"
import type { Interval } from "@efftui/tracer/Intervals.ts"
import * as SpanTree from "@efftui/tracer/SpanTree.ts"
import { TraceScope } from "@efftui/tracer/TraceScope.ts"

export type FlameNode = {
  readonly name: string
  readonly total: number
  readonly self: number
  readonly count: number
  readonly ended: number
  readonly endedTotal: number
  readonly failed: number
  readonly running: number
  readonly lastSeen: number
  readonly children: ReadonlyArray<FlameNode>
}

export const hasUnendedTime = (node: FlameNode) => node.running + node.lastSeen > 0

/** `settled` is true when no span in it is running, so it stays the same at any later `now`. */
export type FlameGraph = {
  readonly root: FlameNode
  readonly settled: boolean
}

/** A box's span names below the root of its graph; the root's path is empty. */
export type NamePath = ReadonlyArray<string>

export const samePath = Array.makeEquivalence(Equivalence.String)

export const startsWith: {
  (start: NamePath): (path: NamePath) => boolean
  (path: NamePath, start: NamePath): boolean
} = Function.dual(2, (path: NamePath, start: NamePath): boolean => samePath(Array.take(path, start.length), start))

type SpanFlame = {
  readonly flame: FlameNode
  readonly interval: Option.Option<Interval>
  readonly settled: boolean
  readonly now: bigint
}

type OwnTime = {
  readonly interval: Option.Option<Interval>
  readonly length: bigint
  readonly self: bigint
  readonly ended: number
  readonly failed: number
  readonly running: number
  readonly lastSeen: number
  readonly settled: boolean
}

export const allTracesName = "all traces"

const longestFirst = Order.combine(
  Order.mapInput(Order.flip(Number.Order), (node: FlameNode) => node.total),
  Order.mapInput(String.Order, (node: FlameNode) => node.name),
)

const sumOf = (nodes: ReadonlyArray<FlameNode>, figure: (node: FlameNode) => number) =>
  Number.sumAll(Array.map(nodes, figure))

const summed = (name: string, nodes: ReadonlyArray<FlameNode>, children: ReadonlyArray<FlameNode>): FlameNode => ({
  name,
  total: sumOf(nodes, (node) => node.total),
  self: sumOf(nodes, (node) => node.self),
  count: sumOf(nodes, (node) => node.count),
  ended: sumOf(nodes, (node) => node.ended),
  endedTotal: sumOf(nodes, (node) => node.endedTotal),
  failed: sumOf(nodes, (node) => node.failed),
  running: sumOf(nodes, (node) => node.running),
  lastSeen: sumOf(nodes, (node) => node.lastSeen),
  children,
})

const combined = (name: string, nodes: Array.NonEmptyReadonlyArray<FlameNode>): FlameNode =>
  nodes.length === 1
    ? Array.headNonEmpty(nodes)
    : summed(name, nodes, mergedByName(Array.flatMap(nodes, (node) => node.children)))

export const mergedByName = (nodes: ReadonlyArray<FlameNode>): ReadonlyArray<FlameNode> =>
  Array.sort(
    Record.collect(
      Array.groupBy(nodes, (node) => node.name),
      combined,
    ),
    longestFirst,
  )

const hullOf = (intervals: ReadonlyArray<Interval>): Option.Option<Interval> =>
  Array.match(intervals, {
    onEmpty: () => Option.none(),
    onNonEmpty: (all) =>
      Option.some(
        Array.reduce(all, Array.headNonEmpty(all), (hull, { start, end }) => ({
          start: BigInt.min(hull.start, start),
          end: BigInt.max(hull.end, end),
        })),
      ),
  })

const spanTime = (interval: Interval, children: ReadonlyArray<Interval>) => ({
  interval: Option.some(interval),
  length: interval.end - interval.start,
  self: uncovered(interval, children),
})

const ownTime = (status: SpanTree.SpanStatus, children: ReadonlyArray<Interval>, now: bigint): OwnTime =>
  SpanTree.SpanStatus.$match(status, {
    External: () => ({
      interval: hullOf(children),
      length: unionLength(children),
      self: 0n,
      ended: 0,
      failed: 0,
      running: 0,
      lastSeen: 0,
      settled: true,
    }),
    Running: ({ startTime }) => ({
      ...spanTime({ start: startTime, end: BigInt.max(now, startTime) }, children),
      ended: 0,
      failed: 0,
      running: 1,
      lastSeen: 0,
      settled: false,
    }),
    LastSeen: ({ startTime, lastSeenAt }) => ({
      ...spanTime({ start: startTime, end: lastSeenAt }, children),
      ended: 0,
      failed: 0,
      running: 0,
      lastSeen: 1,
      settled: true,
    }),
    Ended: ({ startTime, duration, exit }) => ({
      ...spanTime({ start: startTime, end: startTime + Duration.toNanosUnsafe(duration) }, children),
      ended: 1,
      failed: Exit.isFailure(exit) ? 1 : 0,
      running: 0,
      lastSeen: 0,
      settled: true,
    }),
  })

const longestExactLength = 9_007_199_254_740_991n

const lengthOf = (nanos: bigint) => Number.Number(BigInt.clamp(nanos, { minimum: 0n, maximum: longestExactLength }))

const spanFlames = new WeakMap<SpanTree.SpanNode, SpanFlame>()

const spanFlame = (tree: SpanTree.SpanTree, node: SpanTree.SpanNode, now: bigint): SpanFlame => {
  const known = spanFlames.get(node)

  if (known !== undefined && (known.settled || known.now === now)) {
    return known
  }

  const children = Array.map(SpanTree.nodes(tree, node.children), (child) => spanFlame(tree, child, now))
  const own = ownTime(SpanTree.status(node), Array.getSomes(Array.map(children, ({ interval }) => interval)), now)

  const total = lengthOf(own.length)

  const flame: FlameNode = {
    name: SpanTree.label(node),
    total,
    self: lengthOf(own.self),
    count: 1,
    ended: own.ended,
    endedTotal: own.ended * total,
    failed: own.failed,
    running: own.running,
    lastSeen: own.lastSeen,
    children: mergedByName(Array.map(children, (child) => child.flame)),
  }

  const merged = {
    flame,
    interval: own.interval,
    settled: own.settled && Array.every(children, ({ settled }) => settled),
    now,
  }

  spanFlames.set(node, merged)

  return merged
}

const allTracesGraphs = new WeakMap<SpanTree.SpanTree, FlameGraph & { readonly now: bigint }>()

const allTracesGraph = (tree: SpanTree.SpanTree, now: bigint): FlameGraph => {
  const known = allTracesGraphs.get(tree)

  if (known !== undefined && (known.settled || known.now === now)) {
    return known
  }

  const traces = Array.map(SpanTree.nodes(tree, tree.roots), (root) => spanFlame(tree, root, now))
  const children = mergedByName(Array.map(traces, ({ flame }) => flame))

  const graph = {
    root: { ...summed(allTracesName, children, children), self: 0 },
    settled: Array.every(traces, ({ settled }) => settled),
    now,
  }

  allTracesGraphs.set(tree, graph)

  return graph
}

/**
 * The spans in `scope` merged by name path, a running span measured up to `now`. Every trace merges under one root
 * named `allTracesName`; a trace the tree no longer holds falls back to every trace.
 */
export const flameGraph: {
  (scope: TraceScope, now: bigint): (tree: SpanTree.SpanTree) => FlameGraph
  (tree: SpanTree.SpanTree, scope: TraceScope, now: bigint): FlameGraph
} = Function.dual(3, (tree: SpanTree.SpanTree, scope: TraceScope, now: bigint): FlameGraph =>
  TraceScope.match(scope, {
    AllTraces: () => allTracesGraph(tree, now),
    Trace: ({ rootId }) =>
      Option.match(SpanTree.find(tree, rootId), {
        onNone: () => allTracesGraph(tree, now),
        onSome: (root) => {
          const { flame, settled } = spanFlame(tree, root, now)

          return { root: flame, settled }
        },
      }),
  }),
)

export const childSpace = (node: FlameNode) =>
  Number.max(
    node.total,
    sumOf(node.children, (child) => child.total),
  )

export const isConcurrent = (node: FlameNode) => sumOf(node.children, (child) => child.total) > node.total

export const childNamed: {
  (name: string): (node: FlameNode) => Option.Option<FlameNode>
  (node: FlameNode, name: string): Option.Option<FlameNode>
} = Function.dual(2, (node: FlameNode, name: string): Option.Option<FlameNode> =>
  Array.findFirst(node.children, (child) => child.name === name),
)

export const nodeAt: {
  (path: NamePath): (root: FlameNode) => Option.Option<FlameNode>
  (root: FlameNode, path: NamePath): Option.Option<FlameNode>
} = Function.dual(2, (root: FlameNode, path: NamePath): Option.Option<FlameNode> =>
  Array.reduce(path, Option.some(root), (found, name) => Option.flatMap(found, (node) => childNamed(node, name))),
)

export const longestExistingPrefix: {
  (path: NamePath): (root: FlameNode) => NamePath
  (root: FlameNode, path: NamePath): NamePath
} = Function.dual(2, (root: FlameNode, path: NamePath): NamePath =>
  Array.match(path, {
    onEmpty: () => [],
    onNonEmpty: ([name, ...below]) =>
      Option.match(childNamed(root, name), {
        onNone: () => [],
        onSome: (child) => [name, ...longestExistingPrefix(child, below)],
      }),
  }),
)

export const height: (node: FlameNode) => number = Function.memoize(
  (node: FlameNode) => 1 + Array.reduce(node.children, 0, (deepest, child) => Number.max(deepest, height(child))),
)
