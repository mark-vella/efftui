import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as HashSet from "effect/HashSet"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Stream from "effect/Stream"
import * as TestClock from "effect/testing/TestClock"

import { Telemetry } from "@efftui/devtools/domain.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { SpanStore, throttledTrees, spanStoreLayer } from "./SpanStore.ts"
import * as SpanTree from "./SpanTree.ts"
import { fixtureClient, someParent, span, spanEvent, spanJson, reported, startedAt } from "./fixtures.ts"

const it = testEffect(spanStoreLayer)

const roots = (count: number) =>
  Array.makeBy(count, (index) => span({ spanId: `span-${index + 1}`, name: `span-${index + 1}` }))

const labels = (tree: SpanTree.SpanTree, expanded: ReadonlyArray<string>) =>
  Array.map(SpanTree.visibleRows(tree, HashSet.fromIterable(expanded)), (row) => SpanTree.label(row.node))

describe("SpanStore", () => {
  it.effect("ingested spans and events are visible in the observed tree", () =>
    Effect.gen(function* () {
      const store = yield* SpanStore

      yield* store.ingest(reported(span({ spanId: "root", name: "root" })))
      yield* store.ingest(
        reported(
          span({ spanId: "child", name: "child", parent: someParent(spanJson({ spanId: "root", name: "root" })) }),
        ),
      )
      yield* store.ingest(reported(spanEvent("child", "hello", "1500")))

      const tree = yield* store.tree
      const child = Option.getOrThrow(SpanTree.find(tree, "child"))

      expect(labels(tree, ["root"])).toEqual(["root", "child"])
      expect(Array.map(child.events, (event) => event.name)).toEqual(["hello"])
    }),
  )

  it.effect("subscribers observe the current tree and each ingest", () =>
    Effect.gen(function* () {
      const store = yield* SpanStore

      yield* store.ingest(reported(span({ spanId: "first", name: "first" })))

      const subscribed = yield* Deferred.make<void>()

      const observed = yield* store.changes.pipe(
        Stream.tap(() => Deferred.succeed(subscribed, undefined)),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      )

      yield* Deferred.await(subscribed)
      yield* store.ingest(reported(span({ spanId: "second", name: "second" })))

      const trees = yield* Fiber.join(observed)

      expect(Array.map(trees, (tree) => labels(tree, []))).toEqual([["first"], ["second", "first"]])
    }),
  )

  it.effect("an event for an unknown span publishes no change", () =>
    Effect.gen(function* () {
      const store = yield* SpanStore

      yield* store.ingest(reported(span({ spanId: "first", name: "first" })))

      const subscribed = yield* Deferred.make<void>()

      const observed = yield* store.changes.pipe(
        Stream.tap(() => Deferred.succeed(subscribed, undefined)),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild,
      )

      yield* Deferred.await(subscribed)
      yield* store.ingest(reported(spanEvent("missing", "lost", "1500")))
      yield* store.ingest(reported(span({ spanId: "second", name: "second" })))

      const trees = yield* Fiber.join(observed)

      expect(Array.map(trees, (tree) => labels(tree, []))).toEqual([["first"], ["second", "first"]])
    }),
  )

  it.effect("reset empties the store and later spans start a fresh tree", () =>
    Effect.gen(function* () {
      const store = yield* SpanStore

      yield* store.ingest(reported(span({ spanId: "before", name: "before" })))
      yield* store.reset

      const cleared = yield* store.tree

      yield* store.ingest(reported(span({ spanId: "after", name: "after" })))

      const refilled = yield* store.tree

      expect(cleared.roots).toEqual([])
      expect(SpanTree.find(cleared, "before")).toEqual(Option.none())
      expect(labels(refilled, [])).toEqual(["after"])
    }),
  )

  it.effect("a departure stops its client's running spans at the time it carries, not when the store takes it", () =>
    Effect.gen(function* () {
      const store = yield* SpanStore

      yield* store.ingest(reported(span({ spanId: "job", name: "job", status: startedAt("1000") })))
      yield* TestClock.adjust("1 minute")
      yield* store.ingest(Telemetry.Departed({ clientId: fixtureClient, at: 5000n }))

      const tree = yield* store.tree

      expect(Option.map(SpanTree.find(tree, "job"), SpanTree.status)).toEqual(
        Option.some(SpanTree.SpanStatus.LastSeen({ startTime: 1000n, lastSeenAt: 5000n })),
      )
    }),
  )
})

const receivedTrees = Effect.gen(function* () {
  const store = yield* SpanStore
  const received = yield* Ref.make<ReadonlyArray<SpanTree.SpanTree>>([])
  const subscribed = yield* Deferred.make<void>()

  yield* throttledTrees(store.changes).pipe(
    Stream.runForEach((tree) =>
      Ref.update(received, Array.append(tree)).pipe(Effect.andThen(Deferred.succeed(subscribed, undefined))),
    ),
    Effect.forkScoped,
  )
  yield* Deferred.await(subscribed)

  return received
})

describe("throttledTrees", () => {
  it.effect("300 changes over 300 ms reach the tracer as at most 5 trees, the last one holding every span", () =>
    Effect.gen(function* () {
      const store = yield* SpanStore
      const received = yield* receivedTrees

      yield* Effect.forEach(
        roots(300),
        (root) => store.ingest(reported(root)).pipe(Effect.andThen(TestClock.adjust("1 millis"))),
        { concurrency: 1, discard: true },
      )
      yield* TestClock.adjust("1 second")

      const trees = yield* Ref.get(received)

      expect(trees.length).toBeLessThanOrEqual(5)
      expect(Option.map(Array.last(trees), (tree) => tree.roots.length)).toEqual(Option.some(300))
    }),
  )

  it.effect("a burst of changes reaches the tracer as its newest tree one interval after the previous tree", () =>
    Effect.gen(function* () {
      const store = yield* SpanStore
      const received = yield* receivedTrees

      yield* Effect.forEach(
        roots(10),
        (root) => store.ingest(reported(root)).pipe(Effect.andThen(TestClock.adjust("1 millis"))),
        { concurrency: 1, discard: true },
      )
      yield* TestClock.adjust("90 millis")

      const trees = yield* Ref.get(received)

      expect(Array.map(trees, (tree) => tree.roots.length)).toEqual([0, 10])
    }),
  )
})
