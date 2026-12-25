import { expect, test } from "bun:test"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"

import { CommandRequests } from "@efftui/commands/CommandRequests.ts"
import { appLayerOn } from "@efftui/testing/app-layer.ts"
import { frameShowing, press, settledFrame, startSession } from "@efftui/testing/app-session.ts"

const copyDies = Layer.succeed(CommandRequests, {
  request: Effect.fn("CommandRequests.request")(() => Effect.die(new Error("the copy broke"))),
  next: Effect.never,
}).pipe(Layer.provideMerge(appLayerOn(0)))

test("a pane that crashes says so in its place, and the other sections keep working", async () => {
  const setup = await startSession(copyDies, { width: 120, height: 34 })

  await press(setup, "y")

  await frameShowing(setup, "This pane crashed. Restart efftui to get it back.")

  const crashed = await settledFrame(setup)

  await press(setup, "]")

  const tracer = await settledFrame(setup)

  expect(crashed).toContain("the copy broke")
  expect(tracer).toContain("Tracer")
  expect(tracer).not.toContain("This pane crashed")
})

test("the Metrics section says so when it crashes", async () => {
  const setup = await startSession(copyDies, { width: 120, height: 34 })

  await press(setup, "]")
  await press(setup, "]")
  await frameShowing(setup, "Metrics · Tree")
  await press(setup, "y")

  await frameShowing(setup, "This pane crashed. Restart efftui to get it back.")

  expect(await settledFrame(setup)).toContain("the copy broke")
})
