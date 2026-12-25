import * as Array from "effect/Array"
import * as Data from "effect/Data"
import * as Duration from "effect/Duration"
import * as Function from "effect/Function"
import * as Option from "effect/Option"

import { operations } from "./OperationStats.ts"
import type { Latency } from "./OperationStats.ts"
import * as SpanTree from "./SpanTree.ts"

type EndedSpan = {
  readonly spanId: string
  readonly nanos: bigint
}

const endedNanos = (node: SpanTree.SpanNode): Option.Option<bigint> =>
  SpanTree.SpanStatus.$match(SpanTree.status(node), {
    External: () => Option.none(),
    Running: () => Option.none(),
    LastSeen: () => Option.none(),
    Ended: (ended) => {
      const nanos = Duration.toNanosUnsafe(ended.duration)

      return Option.some(nanos)
    },
  })

const endedByName: (tree: SpanTree.SpanTree) => ReadonlyMap<string, ReadonlyArray<EndedSpan>> = Function.memoize(
  (tree) => {
    const byName = new Map<string, Array<EndedSpan>>()

    for (const node of SpanTree.allSpans(tree)) {
      for (const nanos of Option.toArray(endedNanos(node))) {
        const name = SpanTree.label(node)
        const ended = { spanId: node.spanId, nanos }
        const group = byName.get(name)

        if (group === undefined) {
          byName.set(name, [ended])
        } else {
          group.push(ended)
        }
      }
    }

    return byName
  },
)

export type Comparison = Data.TaggedEnum<{
  NotEnded: {}
  Compared: {
    readonly name: string
    readonly nanos: bigint
    readonly others: number
    readonly faster: number
    readonly tied: number
    readonly slower: number
    readonly latency: Latency
  }
}>

export const Comparison = Data.taggedEnum<Comparison>()

const compared = (tree: SpanTree.SpanTree, node: SpanTree.SpanNode, nanos: bigint): Option.Option<Comparison> => {
  const name = SpanTree.label(node)
  const others = Array.filter(endedByName(tree).get(name) ?? [], (other) => other.spanId !== node.spanId)

  return Array.findFirst(operations(tree), (operation) => operation.name === name).pipe(
    Option.flatMap((operation) => operation.latency),
    Option.map((latency) =>
      Comparison.Compared({
        name,
        nanos,
        others: others.length,
        faster: Array.filter(others, (other) => other.nanos < nanos).length,
        tied: Array.filter(others, (other) => other.nanos === nanos).length,
        slower: Array.filter(others, (other) => other.nanos > nanos).length,
        latency,
      }),
    ),
  )
}

export const sameNameComparison: {
  (spanId: string): (tree: SpanTree.SpanTree) => Option.Option<Comparison>
  (tree: SpanTree.SpanTree, spanId: string): Option.Option<Comparison>
} = Function.dual(2, (tree: SpanTree.SpanTree, spanId: string): Option.Option<Comparison> =>
  Option.gen(function* () {
    const node = yield* SpanTree.find(tree, spanId)

    return yield* Option.match(endedNanos(node), {
      onNone: () => Option.some(Comparison.NotEnded()),
      onSome: (nanos) => compared(tree, node, nanos),
    })
  }),
)
