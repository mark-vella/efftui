import * as Clock from "effect/Clock"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Schedule from "effect/Schedule"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"

import { Telemetry } from "@efftui/devtools/domain.ts"
import type { SessionRequestFailed } from "@efftui/session/error.ts"
import { createEffectEventStreamLogic } from "@xstate/effect"

import * as SpanTree from "./SpanTree.ts"

export class SpanStore extends Context.Service<
  SpanStore,
  {
    readonly tree: Effect.Effect<SpanTree.SpanTree>
    readonly changes: Stream.Stream<SpanTree.SpanTree>
    readonly ingest: (telemetry: Telemetry) => Effect.Effect<void>
    readonly reset: Effect.Effect<void, SessionRequestFailed>
  }
>()("efftui/tracer/SpanStore") {
  static readonly layer = Layer.effect(
    SpanStore,
    Effect.gen(function* () {
      const ref = yield* SubscriptionRef.make(SpanTree.empty)

      const change = (next: (current: SpanTree.SpanTree) => SpanTree.SpanTree) =>
        SubscriptionRef.updateSome(ref, (current) => Option.liftPredicate(next(current), (tree) => tree !== current))

      const ingest = Telemetry.$match({
        Reported: ({ clientId, message }) => change((tree) => SpanTree.ingest(tree, message, clientId)),
        Departed: ({ clientId, at }) => change((tree) => SpanTree.departed(tree, clientId, at)),
      })

      const reset = SubscriptionRef.update(ref, SpanTree.cleared).pipe(Effect.withSpan("SpanStore.reset"))

      return SpanStore.of({ tree: SubscriptionRef.get(ref), changes: SubscriptionRef.changes(ref), ingest, reset })
    }),
  )
}

const treeUpdateInterval = Duration.millis(100)

/**
 * The trees `changes` publishes, at most one per 100 ms. Each tree is the newest one when it is emitted, so a change
 * shows within one interval and the last change is never dropped.
 */
export const throttledTrees = (changes: Stream.Stream<SpanTree.SpanTree>) =>
  changes.pipe(
    Stream.buffer({ capacity: 1, strategy: "sliding" }),
    Stream.flatMap((tree) =>
      Stream.make(tree).pipe(Stream.concat(Stream.fromEffectDrain(Effect.sleep(treeUpdateInterval)))),
    ),
  )

const warmedTrees = (warm: (tree: SpanTree.SpanTree) => void) =>
  Stream.unwrap(
    SpanStore.useSync((store) =>
      throttledTrees(store.changes).pipe(Stream.tap((tree) => Effect.sync(() => warm(tree)))),
    ),
  )

export const treeChanges = (warm: (tree: SpanTree.SpanTree) => void = Function.constVoid) =>
  createEffectEventStreamLogic(warmedTrees(warm).pipe(Stream.map((tree) => ({ type: "TREE.CHANGED" as const, tree }))))

export const stampedTreeChanges = (warm: (tree: SpanTree.SpanTree) => void = Function.constVoid) =>
  createEffectEventStreamLogic(
    warmedTrees(warm).pipe(
      Stream.mapEffect((tree) =>
        Effect.map(Clock.currentTimeNanos, (now) => ({ type: "TREE.CHANGED" as const, tree, now })),
      ),
    ),
  )

const tickInterval = Duration.millis(100)

export const clockTicks = createEffectEventStreamLogic(
  Stream.fromEffectSchedule(Clock.currentTimeNanos, Schedule.spaced(tickInterval)).pipe(
    Stream.map((now) => ({ type: "CLOCK.TICKED" as const, now })),
  ),
)
