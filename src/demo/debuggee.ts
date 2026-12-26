import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Schedule from "effect/Schedule"

import { runFixture } from "../testing/run-fixture.ts"

class Inventory extends Context.Service<Inventory, { readonly warehouse: string; readonly stock: number }>()(
  "@markvella/efftui/demo/debuggee/Inventory",
) {}

const pauseHere = Effect.sync(() => {
  debugger
})

const restock = pauseHere.pipe(
  Effect.withSpan("demo.restock", { attributes: { "restock.sku": "kettle-01", "restock.quantity": 12 } }),
  Effect.withSpan("demo.order", { attributes: { "order.id": 4711 } }),
)

const crash = Effect.die(new Error("demo defect: stock went negative")).pipe(Effect.withSpan("demo.crash"))

const tick = restock.pipe(Effect.andThen(Effect.forkChild(crash)))

const program = Effect.gen(function* () {
  // Started at once, so it has its span at the first pause.
  yield* Effect.forkChild(Effect.never.pipe(Effect.withSpan("demo.heartbeat")), { startImmediately: true })
  yield* tick.pipe(Effect.repeat(Schedule.spaced("1 second")))
}).pipe(Effect.provideService(Inventory, { warehouse: "north", stock: 3 }))

runFixture(program)
