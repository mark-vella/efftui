import { expect, test } from "bun:test"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"

import { CommandRequests } from "@efftui/commands/CommandRequests.ts"
import { DebugAuthority } from "@efftui/debugger/DebugAuthority.ts"
import { appLayerOn } from "@efftui/testing/app-layer.ts"
import { frameShowing, inScope, press, settledFrame, startSession, statusRow } from "@efftui/testing/app-session.ts"
import { attachedTo, checkoutSession } from "@efftui/testing/debug-session.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import { headerRows } from "@efftui/ui/layout-budget.ts"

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

test("a header and a notice line that crash say so in their rows, and the panes keep working", async () => {
  const brokenLines = Layer.mergeAll(
    Layer.mock(SpanStore)({ trees: Stream.die(new Error("the spans broke")) }),
    Layer.mock(CommandRequests)({ next: Effect.die(new Error("the commands broke")) }),
  ).pipe(Layer.provideMerge(appLayerOn(0)))

  const setup = await startSession(brokenLines, { width: 120, height: 34 })
  const frame = await frameShowing(setup, "the commands broke")

  expect(frame.split("\n")[0]).toStartWith(" This line crashed. Restart efftui to get it back. Error: the spans broke")
  expect(frame.split("\n")[headerRows]).toContain("Clients")
  expect(frame.trimEnd().split("\n").at(-1)).toContain("? help")
})

test("the header stops naming the server and its clients once the Clients pane, which reads them, crashes", async () => {
  const setup = await startSession(copyDies, { width: 120, height: 34 })

  await press(setup, "s")

  const before = await frameShowing(setup, "server listening on")

  await press(setup, "y")

  const crashed = await frameShowing(setup, "This pane crashed. Restart efftui to get it back.")

  expect(before.split("\n")[0]).toContain(" · 0 clients")
  expect(crashed.split("\n")[0]?.trimEnd()).toBe(" efftui  server state unknown")
})

test("the status line stops naming the debug session once the Debug section, which reads it, crashes", async () => {
  const scope = Scope.makeUnsafe()
  const broken = Deferred.makeUnsafe<void>()

  const changesBreak = Layer.effect(
    DebugAuthority,
    DebugAuthority.useSync((authority) =>
      DebugAuthority.of({
        ...authority,
        changes: Stream.merge(
          authority.changes,
          broken.pipe(Deferred.await, Effect.andThen(Effect.die(new Error("the debugger broke"))), Stream.fromEffect),
        ),
      }),
    ),
  ).pipe(Layer.provideMerge(attachedTo(checkoutSession)), Layer.provideMerge(appLayerOn(0)))

  const setup = await startSession(changesBreak, { width: 120, height: 34, scope })

  await frameShowing(setup, "● debug paused")
  await inScope(scope, Deferred.succeed(broken, undefined))
  await frameShowing(setup, "● debug state unknown")

  expect(statusRow(setup)).not.toContain("paused")
  expect(statusRow(setup)).not.toContain("debugger held")
})
