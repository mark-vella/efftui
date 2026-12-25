import { describe, expect } from "bun:test"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Schedule from "effect/Schedule"
import * as String from "effect/String"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { BunServices } from "@effect/platform-bun"
import { appLayerOn } from "@efftui/testing/app-layer.ts"
import { closeSession, frameShowing, press, startSession } from "@efftui/testing/app-session.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { freePort } from "@efftui/testing/free-port.ts"
import type { TestRendererSetup } from "@opentui/core/testing"

import { withShowcase } from "./showcase-process.ts"

const it = testEffect(BunServices.layer)

const sessionBudget = Duration.toMillis(Duration.seconds(30))

const showcaseStartBound = Duration.seconds(10)

const startDemoApp = Effect.gen(function* () {
  const port = yield* freePort
  const setup = yield* Effect.promise(() => appLayerOn(port).pipe(withShowcase, startSession))

  return { setup, port }
})

const toggleServer = (setup: TestRendererSetup) => Effect.promise(() => press(setup, "s"))

const untilShowcaseListedAs = (setup: TestRendererSetup, client: number) =>
  Effect.promise(() => frameShowing(setup, `● showcase  #${client}`, showcaseStartBound))

const showcaseProcessCount = (port: number) =>
  ChildProcessSpawner.ChildProcessSpawner.use((spawner) =>
    spawner.lines(ChildProcess.make("ps", ["axeww"], { forceKillAfter: "5 seconds" })),
  ).pipe(
    Effect.map(
      (processes) => processes.filter(String.includes(`DEVTOOLS_URL=ws://127.0.0.1:${port}/?name=showcase`)).length,
    ),
  )

const showcaseProcessesOnceSettled = (port: number, expected: number) =>
  showcaseProcessCount(port).pipe(
    Effect.repeat({ until: (count) => count === expected, schedule: Schedule.spaced("100 millis"), times: 30 }),
  )

describe("the demo app", () => {
  it.live(
    "starts its server at launch, runs the showcase app as its client, and stops it when the app quits",
    () =>
      Effect.gen(function* () {
        const { setup, port } = yield* startDemoApp

        yield* untilShowcaseListedAs(setup, 1)

        const whileRunning = yield* showcaseProcessCount(port)

        expect(whileRunning).toBe(1)

        yield* Effect.promise(() => closeSession())

        const afterQuit = yield* showcaseProcessCount(port)

        expect(afterQuit).toBe(0)
      }),
    sessionBudget,
  )

  it.live(
    "stops the showcase app with the server and starts a fresh one when the server listens again",
    () =>
      Effect.gen(function* () {
        const { setup, port } = yield* startDemoApp

        yield* untilShowcaseListedAs(setup, 1)
        yield* toggleServer(setup)
        yield* Effect.promise(() => frameShowing(setup, "server stopped"))

        const settled = yield* showcaseProcessesOnceSettled(port, 0)

        expect(settled).toBe(0)

        yield* toggleServer(setup)
        yield* untilShowcaseListedAs(setup, 2)

        const restarted = yield* showcaseProcessCount(port)

        expect(restarted).toBe(1)
      }),
    sessionBudget,
  )
})
