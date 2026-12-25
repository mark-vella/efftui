import { expect } from "bun:test"
import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Ref from "effect/Ref"

import { it } from "@efftui/testing/effect-test.ts"

const finalized = Ref.makeUnsafe<ReadonlyArray<string>>([])

const hangWithFinalizer = (budget: string) =>
  Effect.addFinalizer(() => Ref.update(finalized, Array.append(budget))).pipe(Effect.andThen(Effect.never))

it.effect("hangs past a number budget", () => hangWithFinalizer("number"), 50)

it.effect("hangs past a { timeout } budget", () => hangWithFinalizer("{ timeout }"), { timeout: 50 })

it.effect("each hung test's finalizer ran before the next test started", () =>
  Effect.gen(function* () {
    const ran = yield* Ref.get(finalized)

    expect(ran).toEqual(["number", "{ timeout }"])
  }),
)
