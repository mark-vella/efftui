import { expect, test } from "bun:test"
import * as Context from "effect/Context"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Layer from "effect/Layer"
import * as Scope from "effect/Scope"
import * as Stream from "effect/Stream"
import * as SubscriptionRef from "effect/SubscriptionRef"

import { CommandRequests } from "@efftui/commands/CommandRequests.ts"
import { DebugAuthority } from "@efftui/debugger/DebugAuthority.ts"
import * as RemoteSession from "@efftui/remote/RemoteSession.ts"
import * as AppLayers from "@efftui/testing/app-layer.ts"
import * as AppSession from "@efftui/testing/app-session.ts"
import { attachedTo, checkoutSession } from "@efftui/testing/debug-session.ts"
import { remoteOverSession } from "@efftui/testing/remote-session.ts"
import { SpanStore } from "@efftui/tracer/SpanStore.ts"
import { headerRows } from "@efftui/ui/layout-budget.ts"

const copyDies = Layer.succeed(CommandRequests, {
  request: Effect.fn("CommandRequests.request")(() => Effect.die(new Error("the copy broke"))),
  next: Effect.never,
}).pipe(Layer.provideMerge(AppLayers.appLayerOn(0)))

test("a pane that crashes says so in its place, and the other sections keep working", async () => {
  const setup = await AppSession.startSession(copyDies, { width: 120, height: 34 })

  await AppSession.press(setup, "y")

  await AppSession.frameShowing(setup, "This pane crashed. Restart efftui to get it back.")

  const crashed = await AppSession.settledFrame(setup)

  await AppSession.press(setup, "]")

  const tracer = await AppSession.settledFrame(setup)

  expect(crashed).toContain("the copy broke")
  expect(tracer).toContain("Tracer")
  expect(tracer).not.toContain("This pane crashed")
})

test("the Metrics section says so when it crashes", async () => {
  const setup = await AppSession.startSession(copyDies, { width: 120, height: 34 })

  await AppSession.press(setup, "]")
  await AppSession.press(setup, "]")
  await AppSession.frameShowing(setup, "Metrics · Tree")
  await AppSession.press(setup, "y")

  await AppSession.frameShowing(setup, "This pane crashed. Restart efftui to get it back.")

  expect(await AppSession.settledFrame(setup)).toContain("the copy broke")
})

test("a header and a notice line that crash say so in their rows, and the panes keep working", async () => {
  const brokenLines = Layer.mergeAll(
    Layer.mock(SpanStore)({ trees: Stream.die(new Error("the spans broke")) }),
    Layer.mock(CommandRequests)({ next: Effect.die(new Error("the commands broke")) }),
  ).pipe(Layer.provideMerge(AppLayers.appLayerOn(0)))

  const setup = await AppSession.startSession(brokenLines, { width: 120, height: 34 })
  const frame = await AppSession.frameShowing(setup, "the commands broke")

  expect(frame.split("\n")[0]).toStartWith(" This line crashed. Restart efftui to get it back. Error: the spans broke")
  expect(frame.split("\n")[headerRows]).toContain("Clients")
  expect(frame.trimEnd().split("\n").at(-1)).toContain("? help")
})

test("the header stops naming the server and its clients once the Clients pane, which reads them, crashes", async () => {
  const setup = await AppSession.startSession(copyDies, { width: 120, height: 34 })

  await AppSession.press(setup, "s")

  const before = await AppSession.frameShowing(setup, "server listening on")

  await AppSession.press(setup, "y")

  const crashed = await AppSession.frameShowing(setup, "This pane crashed. Restart efftui to get it back.")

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
  ).pipe(Layer.provideMerge(attachedTo(checkoutSession)), Layer.provideMerge(AppLayers.appLayerOn(0)))

  const setup = await AppSession.startSession(changesBreak, { width: 120, height: 34, scope })

  await AppSession.frameShowing(setup, "● debug paused")
  await AppSession.inScope(scope, Deferred.succeed(broken, undefined))
  await AppSession.frameShowing(setup, "● debug state unknown")

  expect(AppSession.statusRow(setup)).not.toContain("paused")
  expect(AppSession.statusRow(setup)).not.toContain("debugger held")
})

/** Breaks the reconnect banner, which the root draws itself. Compared by reference, so that only the banner reads it. */
const unreadableLink = Equal.byReferenceUnsafe({
  ...RemoteSession.RemoteConnection.Reconnecting({ reason: RemoteSession.Disconnect.Ended(), attempt: 1 }),
  get attempt(): number {
    throw new Error("the banner broke")
  },
})

test("a crash of what draws the whole screen says so with its cause, and q still quits", async () => {
  const scope = Scope.makeUnsafe()
  const remote = await AppSession.inScope(scope, Layer.build(remoteOverSession({ server: { port: 0 } })))
  const { connection } = Context.get(remote, RemoteSession.RemoteSession)
  const layer = AppLayers.remoteAppLayerWith(Layer.succeedContext(remote), AppLayers.appConfigTestLayer({}))
  const { setup, app } = await AppSession.mountSession(layer, { width: 120, height: 34, scope })

  await AppSession.frameShowing(setup, "? help")

  await AppSession.inScope(scope, SubscriptionRef.set(connection, unreadableLink))

  const crashed = await AppSession.frameShowing(setup, "efftui crashed. Quit and start it again.")

  await AppSession.press(setup, "q")

  expect(crashed).toContain("Error: the banner broke")
  expect(AppSession.hasQuit(app)).toBe(true)
})

test("a crash of the first frame says so with its cause, and q still quits", async () => {
  const scope = Scope.makeUnsafe()
  const remote = await AppSession.inScope(scope, Layer.build(remoteOverSession({ server: { port: 0 } })))
  const { connection } = Context.get(remote, RemoteSession.RemoteSession)
  const layer = AppLayers.remoteAppLayerWith(Layer.succeedContext(remote), AppLayers.appConfigTestLayer({}))

  await AppSession.inScope(scope, SubscriptionRef.set(connection, unreadableLink))

  const { setup, app } = await AppSession.mountSession(layer, { width: 120, height: 34, scope })
  const crashed = await AppSession.frameShowing(setup, "efftui crashed. Quit and start it again.")

  await AppSession.press(setup, "q")

  expect(crashed).toContain("Error: the banner broke")
  expect(AppSession.hasQuit(app)).toBe(true)
})
