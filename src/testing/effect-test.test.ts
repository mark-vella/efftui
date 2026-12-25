import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Clock from "effect/Clock"
import * as Console from "effect/Console"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import * as Ref from "effect/Ref"
import * as Stream from "effect/Stream"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"
import * as TestClock from "effect/testing/TestClock"
import * as TestConsole from "effect/testing/TestConsole"

import { BunServices } from "@effect/platform-bun"

import { it, testEffect } from "./effect-test.ts"

class Counter extends Context.Service<Counter, Ref.Ref<number>>()(
  "@markvella/efftui/testing/effect-test.test/Counter",
) {}

const counted = Ref.make(0).pipe(Layer.effect(Counter), testEffect)

const spawning = testEffect(BunServices.layer)

const closed = Ref.makeUnsafe<ReadonlyArray<string>>([])

const runTimeoutFixture = Effect.gen(function* () {
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

  const bun = yield* spawner.spawn(
    ChildProcess.make(process.execPath, ["test", "./src/testing/fixtures/effect-test-timeout.ts"], {
      cwd: path.resolve(import.meta.dirname, "..", ".."),
      env: { FORCE_COLOR: "0" },
      extendEnv: true,
      forceKillAfter: "5 seconds",
    }),
  )

  const output = yield* bun.all.pipe(Stream.decodeText(), Stream.mkString)
  const exitCode = yield* bun.exitCode

  return { output, exitCode }
})

describe("effect-test runner", () => {
  it.effect("it.effect runs on TestClock, so a forked hour-long sleep wakes once the clock is adjusted", () =>
    Effect.gen(function* () {
      const sleeper = yield* Effect.succeed("woke").pipe(Effect.delay("1 hour"), Effect.forkScoped)

      yield* TestClock.adjust("1 hour")

      const woken = yield* Fiber.join(sleeper)

      expect(woken).toBe("woke")
    }),
  )

  it.effect("a finalizer added in one test runs when that test ends", () =>
    Effect.addFinalizer(() => Ref.update(closed, Array.append("closed"))),
  )

  it.effect("the next test sees the previous test's finalizer has run", () =>
    Effect.gen(function* () {
      const ran = yield* Ref.get(closed)

      expect(ran).toEqual(["closed"])
    }),
  )

  it.live("it.live reads the real clock", () =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis

      expect(now).toBeGreaterThan(1_000_000)
    }),
  )

  it.live("it.live captures Console output in TestConsole", () =>
    Effect.gen(function* () {
      yield* Console.log("hello")

      const printed = yield* TestConsole.logLines

      expect(printed).toEqual(["hello"])
    }),
  )

  for (const round of [1, 2]) {
    counted.effect(`testEffect builds its layer afresh for test ${round}`, () =>
      Effect.gen(function* () {
        const counter = yield* Counter

        const count = yield* Ref.updateAndGet(counter, (built) => built + 1)

        expect(count).toBe(1)
      }),
    )
  }

  spawning.live(
    "a hang fails at its number or { timeout } budget with a TimeoutError, and its finalizer ran before the next test",
    () =>
      Effect.gen(function* () {
        const { output, exitCode } = yield* runTimeoutFixture

        expect(exitCode).toBe(ChildProcessSpawner.ExitCode(1))
        expect(output).toContain("(fail) hangs past a number budget")
        expect(output).toContain("(fail) hangs past a { timeout } budget")
        expect(output.match(/TimeoutError: Operation timed out after '50ms'/gu)).toHaveLength(2)
        expect(output).toContain(" 1 pass\n 2 fail\n")
      }),
    15_000,
  )
})
