import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Schedule from "effect/Schedule"

import { runFixture } from "../testing/run-fixture.ts"

class Inventory extends Context.Service<Inventory, { readonly warehouse: string; readonly stock: number }>()(
  "demo/Inventory",
) {}

const pauseHere = Effect.sync(() => {
  // oxlint-disable-next-line no-debugger -- with the debugger attached, the demo pauses here so the Debug section has a paused program to show
  debugger
})

const restock = pauseHere.pipe(
  Effect.withSpan("demo.restock", { attributes: { "restock.sku": "kettle-01", "restock.quantity": 12 } }),
  Effect.withSpan("demo.order", { attributes: { "order.id": 4711 } }),
)

const crash = Effect.die(new Error("demo defect: stock went negative")).pipe(Effect.withSpan("demo.crash"))

const tick = restock.pipe(Effect.andThen(Effect.forkChild(crash)))

const program = Effect.gen(function* () {
  yield* Effect.forkChild(Effect.never.pipe(Effect.withSpan("demo.heartbeat")))
  yield* tick.pipe(Effect.repeat(Schedule.spaced("1 second")))
}).pipe(Effect.provideService(Inventory, { warehouse: "north", stock: 3 }))

runFixture(program)
