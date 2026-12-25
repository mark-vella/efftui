import { describe, expect } from "bun:test"
import * as Clock from "effect/Clock"
import * as DateTime from "effect/DateTime"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as Atom from "effect/reactivity/Atom"
import * as AtomRegistry from "effect/reactivity/AtomRegistry"

import { appRuntime, runAppOn } from "@efftui/app/runtime.ts"
import type { AppLayer } from "@efftui/app/runtime.ts"
import { createEffectLogic, setupEffect, waitFor } from "@xstate/effect"
import { createActorAtoms } from "@xstate/effect/atom"

import { appLayerOn } from "./app-layer.ts"
import { emptyCensusApp, freezeSystemTime, frozenClock, thawSystemTime } from "./census-app.ts"
import { it } from "./effect-test.ts"

const sleptFor = Duration.millis(20)

const readClock = createEffectLogic(
  Clock.clockWith((clock) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now
      const millis = yield* clock.currentTimeMillis
      const nanos = yield* clock.currentTimeNanos
      const before = clock.monotonicTimeNanosUnsafe()

      yield* clock.sleep(sleptFor)

      const after = yield* clock.monotonicTimeNanos

      return [
        `${DateTime.toEpochMillis(now)}`,
        `${millis}`,
        `${clock.currentTimeMillisUnsafe()}`,
        `${nanos}`,
        `${clock.currentTimeNanosUnsafe()}`,
        after - before >= Duration.toNanosUnsafe(sleptFor) ? "timers run" : "timers stopped",
      ]
    }),
  ),
)

const clockSentinel = setupEffect({
  schemas: { context: Schema.Struct({ reading: Schema.Array(Schema.String) }) },
  actors: { readClock },
}).createMachine({
  id: "clock-sentinel",
  context: { reading: [] },
  initial: "reading",
  states: {
    reading: {
      invoke: { src: "readClock", onDone: ({ event }) => ({ target: "read", context: { reading: event.output } }) },
    },
    read: {},
  },
})

const sentinel = createActorAtoms(appRuntime, clockSentinel)

const nowAtom = Atom.make(DateTime.now)

const nowOn = Effect.fnUntraced(function* (layer: AppLayer) {
  const registry = yield* Effect.acquireRelease(
    Effect.sync(() => AtomRegistry.make({ initialValues: [runAppOn(layer)] })),
    (created) => Effect.sync(() => created.dispose()),
  )

  yield* AtomRegistry.mount(registry, nowAtom)

  const now = yield* AtomRegistry.getResult(registry, nowAtom)

  return DateTime.toEpochMillis(now)
})

const readingOn = Effect.fnUntraced(function* (layer: AppLayer) {
  const registry = yield* Effect.acquireRelease(
    Effect.sync(() => AtomRegistry.make({ initialValues: [runAppOn(layer)] })),
    (created) => Effect.sync(() => created.dispose()),
  )

  yield* AtomRegistry.mount(registry, sentinel.actor)

  const actor = yield* AtomRegistry.getResult(registry, sentinel.actor)
  const read = yield* waitFor(actor, (snapshot) => snapshot.matches("read"))

  return read.context.reading
})

describe("the census clock", () => {
  it.live(
    "an actor on the app runtime reads the frozen instant from every wall-clock accessor, and its timers run",
    () =>
      Effect.gen(function* () {
        const reading = yield* readingOn(emptyCensusApp)

        expect(reading).toEqual([
          "1789999200000",
          "1789999200000",
          "1789999200000",
          "1789999200000000000",
          "1789999200000000000",
          "timers run",
        ])
      }),
  )

  it.live("provided privately to the app layer, the clock does not reach the app runtime's actors", () =>
    Effect.gen(function* () {
      const [now] = yield* readingOn(appLayerOn(0).pipe(Layer.provide(frozenClock)))

      expect(globalThis.Number(now)).toBeGreaterThan(1_789_999_200_000)
    }),
  )

  it.live("an atom outside the app runtime reads the frozen instant while the system time is frozen", () =>
    Effect.gen(function* () {
      yield* Effect.acquireRelease(Effect.sync(freezeSystemTime), () => Effect.sync(thawSystemTime))

      const now = yield* nowOn(emptyCensusApp)

      expect(now).toBe(1_789_999_200_000)
    }),
  )

  it.live("the census clock alone leaves an atom outside the app runtime on the live time", () =>
    Effect.gen(function* () {
      const now = yield* nowOn(emptyCensusApp)

      expect(now).toBeGreaterThan(1_789_999_200_000)
    }),
  )
})
