import * as Array from "effect/Array"
import * as Duration from "effect/Duration"
import * as Exit from "effect/Exit"
import * as Function from "effect/Function"
import * as Number from "effect/Number"
import * as Option from "effect/Option"
import * as Reducer from "effect/Reducer"
import * as Struct from "effect/Struct"

import * as DurationBuckets from "./DurationBuckets.ts"
import { uncovered } from "./Intervals.ts"
import type { Interval } from "./Intervals.ts"
import * as SpanTree from "./SpanTree.ts"

export type NameStats = {
  readonly count: number
  readonly running: number
  readonly lastSeen: number
  readonly ended: number
  readonly failed: number
  readonly histogram: DurationBuckets.Histogram
  readonly min: number
  readonly max: number
  readonly total: number
  readonly self: number
}

export type SubtreeStats = ReadonlyMap<string, NameStats>

export type Latency = {
  readonly ended: number
  readonly min: number
  readonly max: number
  readonly total: number
  readonly self: number
  readonly p50: DurationBuckets.QuantileEstimate
  readonly p95: DurationBuckets.QuantileEstimate
  readonly p99: DurationBuckets.QuantileEstimate
}

export type Operation = {
  readonly name: string
  readonly count: number
  readonly running: number
  readonly lastSeen: number
  readonly failed: number
  readonly latency: Option.Option<Latency>
}

type NameStatsReducers = { readonly [K in keyof NameStats]: Reducer.Reducer<NameStats[K]> }

const nameStatsFields: NameStatsReducers = {
  count: Number.ReducerSum,
  running: Number.ReducerSum,
  lastSeen: Number.ReducerSum,
  ended: Number.ReducerSum,
  failed: Number.ReducerSum,
  histogram: DurationBuckets.ReducerSum,
  min: Number.ReducerMin,
  max: Number.ReducerMax,
  total: Number.ReducerSum,
  self: Number.ReducerSum,
}

const fieldwise = Struct.makeReducer<NameStats>(nameStatsFields)

const combinedField = <K extends keyof NameStats>(all: ReadonlyArray<NameStats>, field: K): NameStats[K] =>
  nameStatsFields[field].combineAll(Array.map(all, (stats) => stats[field]))

const NameStatsReducer = Reducer.make(fieldwise.combine, fieldwise.initialValue, (collection) => {
  const all = Array.fromIterable(collection)

  return {
    count: combinedField(all, "count"),
    running: combinedField(all, "running"),
    lastSeen: combinedField(all, "lastSeen"),
    ended: combinedField(all, "ended"),
    failed: combinedField(all, "failed"),
    histogram: combinedField(all, "histogram"),
    min: combinedField(all, "min"),
    max: combinedField(all, "max"),
    total: combinedField(all, "total"),
    self: combinedField(all, "self"),
  }
})

const statsNamed = (stats: SubtreeStats, name: string) =>
  Option.fromNullishOr(stats.get(name)).pipe(Option.getOrElse(() => NameStatsReducer.initialValue))

const groupedByName = (collection: Iterable<SubtreeStats>) => {
  const groups = new Map<string, Array<NameStats>>()

  for (const stats of collection) {
    for (const [name, named] of stats) {
      const group = groups.get(name)

      if (group === undefined) {
        groups.set(name, [named])
      } else {
        group.push(named)
      }
    }
  }

  return groups
}

const SubtreeStatsReducer = Reducer.make<SubtreeStats>(
  (self, that) =>
    new Map([
      ...self,
      ...Function.pipe(
        that,
        Array.fromIterable,
        Array.map(([name, stats]): [string, NameStats] => [
          name,
          NameStatsReducer.combine(statsNamed(self, name), stats),
        ]),
      ),
    ]),
  new Map(),
  (collection) =>
    Function.pipe(
      groupedByName(collection),
      Array.fromIterable,
      Array.map(([name, group]): [string, NameStats] => [name, NameStatsReducer.combineAll(group)]),
      (entries) => new Map(entries),
    ),
)

const intervalWithin = (within: Interval) => (node: SpanTree.SpanNode) =>
  SpanTree.SpanStatus.$match(SpanTree.status(node), {
    External: () => Option.none<Interval>(),
    Running: (running) => Option.some({ start: running.startTime, end: within.end }),
    LastSeen: (lastSeen) => Option.some({ start: lastSeen.startTime, end: lastSeen.lastSeenAt }),
    Ended: (ended) =>
      Option.some({ start: ended.startTime, end: ended.startTime + Duration.toNanosUnsafe(ended.duration) }),
  })

const selfTime = (span: Interval, children: ReadonlyArray<SpanTree.SpanNode>) => {
  const intervals = Array.map(children, intervalWithin(span))

  return Number.Number(uncovered(span, Array.getSomes(intervals)))
}

const runningSpan: NameStats = { ...NameStatsReducer.initialValue, count: 1, running: 1 }

const lastSeenSpan: NameStats = { ...NameStatsReducer.initialValue, count: 1, lastSeen: 1 }

const withSpan = (merged: SubtreeStats, node: SpanTree.SpanNode, children: ReadonlyArray<SpanTree.SpanNode>) =>
  SpanTree.SpanStatus.$match(SpanTree.status(node), {
    External: () => merged,
    Running: () => SubtreeStatsReducer.combine(merged, new Map([[SpanTree.label(node), runningSpan]])),
    LastSeen: () => SubtreeStatsReducer.combine(merged, new Map([[SpanTree.label(node), lastSeenSpan]])),
    Ended: (ended) => {
      const name = SpanTree.label(node)
      const nanos = Duration.toNanosUnsafe(ended.duration)
      const length = Number.Number(nanos)

      const own: NameStats = {
        count: 1,
        running: 0,
        lastSeen: 0,
        ended: 1,
        failed: Exit.isFailure(ended.exit) ? 1 : 0,
        histogram: DurationBuckets.single(DurationBuckets.bucketOf(length)),
        min: length,
        max: length,
        total: length,
        self: selfTime({ start: ended.startTime, end: ended.startTime + nanos }, children),
      }

      return new Map([...merged, [name, { ...NameStatsReducer.combine(statsNamed(merged, name), own), total: length }]])
    },
  })

const subtrees = new WeakMap<SpanTree.SpanNode, SubtreeStats>()

export const subtreeStats: {
  (node: SpanTree.SpanNode): (tree: SpanTree.SpanTree) => SubtreeStats
  (tree: SpanTree.SpanTree, node: SpanTree.SpanNode): SubtreeStats
} = Function.dual(2, (tree: SpanTree.SpanTree, node: SpanTree.SpanNode): SubtreeStats => {
  const known = subtrees.get(node)

  if (known !== undefined) {
    return known
  }

  const children = SpanTree.nodes(tree, node.children)
  const childStats = Array.map(children, (child) => subtreeStats(tree, child))
  const stats = withSpan(SubtreeStatsReducer.combineAll(childStats), node, children)

  subtrees.set(node, stats)

  return stats
})

export const warmSubtreeStats = (tree: SpanTree.SpanTree): void => {
  for (const root of SpanTree.nodes(tree, tree.roots)) {
    subtreeStats(tree, root)
  }
}

const latencyOf = (stats: NameStats): Option.Option<Latency> =>
  Option.all({
    p50: DurationBuckets.quantile({ histogram: stats.histogram, fraction: 0.5, max: stats.max }),
    p95: DurationBuckets.quantile({ histogram: stats.histogram, fraction: 0.95, max: stats.max }),
    p99: DurationBuckets.quantile({ histogram: stats.histogram, fraction: 0.99, max: stats.max }),
  }).pipe(
    Option.map((quantiles) => ({
      ended: stats.ended,
      min: stats.min,
      max: stats.max,
      total: stats.total,
      self: stats.self,
      ...quantiles,
    })),
  )

const operationOf = (name: string, stats: NameStats): Operation => ({
  name,
  count: stats.count,
  running: stats.running,
  lastSeen: stats.lastSeen,
  failed: stats.failed,
  latency: latencyOf(stats),
})

export const errorRate = (operation: Operation): Option.Option<number> =>
  Option.map(operation.latency, (latency) => operation.failed / latency.ended)

/** Every span name in `tree` with the stats of its spans, in no particular order; the same tree returns the same array. */
export const operations: (tree: SpanTree.SpanTree) => ReadonlyArray<Operation> = Function.memoize((tree) =>
  Function.pipe(
    SpanTree.nodes(tree, tree.roots),
    Array.map((root) => subtreeStats(tree, root)),
    SubtreeStatsReducer.combineAll,
    Array.fromIterable,
    Array.map(([name, stats]) => operationOf(name, stats)),
  ),
)
