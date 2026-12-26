/*
 * Adapted from OpenCode's packages/ai/test/lib/effect.ts at v2.0.24:
 * https://github.com/anomalyco/opencode/blob/e7a34f09bfd9134dfade5a8ddb843f7030bc9a69/packages/ai/test/lib/effect.ts
 *
 * MIT License
 *
 * Copyright (c) 2025 opencode
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { test } from "bun:test"
import type { TestOptions } from "bun:test"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Layer from "effect/Layer"
import * as Predicate from "effect/Predicate"
import type * as Scope from "effect/Scope"
import * as TestClock from "effect/testing/TestClock"
import * as TestConsole from "effect/testing/TestConsole"

type Body<A, E, R> = () => Effect.Effect<A, E, R>

type Test<R> = <A, E>(name: string, body: Body<A, E, R | Scope.Scope>, options?: number | TestOptions) => void

const testEnv = Layer.mergeAll(TestConsole.layer, TestClock.layer())

const liveEnv = TestConsole.layer

const run = <A, E, R, E2>(body: Body<A, E, R | Scope.Scope>, layer: Layer.Layer<R, E2>, timeout: number) =>
  Effect.gen(function* () {
    const exit = yield* Effect.suspend(body).pipe(
      Effect.scoped,
      Effect.provide(layer),
      Effect.timeout(timeout),
      Effect.exit,
    )

    if (Exit.isFailure(exit)) {
      yield* Effect.forEach(Cause.prettyErrors(exit.cause), (error) => Effect.logError(error), { discard: true })
    }

    return yield* exit
  }).pipe(Effect.runPromise)

const make =
  <R, E>(layer: Layer.Layer<R, E>): Test<R> =>
  (name, body, options) => {
    const { timeout = 5000, ...rest } = Predicate.isNumber(options) ? { timeout: options } : (options ?? {})

    test(name, () => run(body, layer, timeout), { ...rest, timeout: timeout + 1000 })
  }

export const testEffect = <R, E>(layer: Layer.Layer<R, E>) => ({
  effect: make(Layer.provideMerge(layer, testEnv)),
  live: make(Layer.provideMerge(layer, liveEnv)),
})

export const it = testEffect(Layer.empty)
