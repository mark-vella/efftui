import { describe, expect } from "bun:test"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Stream from "effect/Stream"
import * as TestHost from "effect/ui/testing/TestHost"

import { commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import { CurrentSession } from "@efftui/debugger/CurrentSession.ts"
import { DebugAuthority, DebuggerState } from "@efftui/debugger/DebugAuthority.ts"
import { DebuggeeState } from "@efftui/debugger/EffectDebugger.ts"
import * as TestComponent from "@efftui/testing/component.ts"
import * as DebugPanes from "@efftui/testing/debug-panes.ts"
import * as DebugSessions from "@efftui/testing/debug-session.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { sessionView, SessionView } from "./session.ts"

const it = testEffect(Layer.mergeAll(commandRequestsLayer, TestComponent.componentHost, Logger.layer([])))

const running = DebuggeeState.Running()

const runningCheckout = {
  ...DebugSessions.checkoutSession,
  state: Stream.make(running).pipe(Stream.concat(Stream.never)),
}

const isRunning = (view: SessionView) => SessionView.guards.Attached(view) && Option.isNone(view.pause)

const reachRunning = (tui: DebugPanes.MountedSession) =>
  TestComponent.reach(tui, (shown) => isRunning(sessionView(shown)))

const authorityStatus = DebugAuthority.use((authority) => authority.status)

/** What the TUI shows and what the debugger holds, once no command of the TUI is running. */
const settled = Effect.fnUntraced(function* (tui: DebugPanes.MountedSession) {
  const shown = yield* TestComponent.reach(tui, (session) => session.phase === "ready")

  return { view: sessionView(shown), status: yield* authorityStatus }
})

for (const { where, through } of DebugSessions.debugLayers) {
  describe(`keys pressed in one read with a debug command, ${where}`, () => {
    it.effect("agent control pressed twice is turned on once", () =>
      Effect.gen(function* () {
        const tui = yield* DebugPanes.mountSession

        yield* TestComponent.press("debug.agent-control", "debug.agent-control")
        const { status } = yield* settled(tui)

        expect(status.agentControl).toBe(true)
      }).pipe(Effect.provide(DebugSessions.debugOver(runningCheckout, through))),
    )

    it.effect("a detach after agent control is ignored, and the program stays attached", () =>
      Effect.gen(function* () {
        const tui = yield* DebugPanes.mountSession

        yield* reachRunning(tui)
        yield* TestComponent.press("debug.agent-control", "debug.detach")
        const { status } = yield* settled(tui)

        expect(status.agentControl).toBe(true)
        expect(DebuggerState.guards.Running(status.state)).toBe(true)
      }).pipe(Effect.provide(DebugSessions.attachedTo(DebugSessions.checkoutSession, { state: running }, through))),
    )

    it.effect("agent control after an attach that is refused at once stays off", () =>
      Effect.gen(function* () {
        const tui = yield* DebugPanes.mountSession

        yield* DebugPanes.typeAttachDraft("not an address")
        yield* TestComponent.press("attach.submit", "debug.agent-control")
        const { view, status } = yield* settled(tui)

        expect(SessionView.guards.Failed(view)).toBe(true)
        expect(status.agentControl).toBe(false)
      }).pipe(Effect.provide(DebugSessions.debugOver(runningCheckout, through))),
    )
  })
}

const heldSession = Effect.fnUntraced(function* (held: "attach" | "pause") {
  const entered = yield* Deferred.make<void>()
  const release = yield* Deferred.make<void>()
  const attaches = yield* Ref.make(0)
  const hold = Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release)))

  const current = CurrentSession.of({
    attach: Effect.fn("CurrentSession.attach")(() =>
      Ref.update(attaches, (count) => count + 1).pipe(
        Effect.andThen(held === "attach" ? hold : Effect.void),
        Effect.as({ ...runningCheckout, pause: held === "pause" ? hold : Effect.void }),
      ),
    ),
    detach: Effect.void,
  })

  return { entered, release, attaches, services: yield* Layer.build(DebugSessions.debugThrough(current)) }
})

it.effect("a detach while an attach waits for the program cancels the attach", () =>
  Effect.gen(function* () {
    const session = yield* heldSession("attach")

    const status = yield* Effect.gen(function* () {
      const tui = yield* DebugPanes.mountSession

      yield* DebugPanes.submitAttach(DebugSessions.checkoutUrl.href)
      yield* Deferred.await(session.entered)
      yield* TestComponent.press("debug.detach")
      yield* TestComponent.reach(tui, (shown) => shown.phase === "ready")
      yield* Deferred.succeed(session.release, undefined)
      yield* TestHost.settle

      return yield* authorityStatus
    }).pipe(Effect.provideContext(session.services))

    expect(DebuggerState.guards.Detached(status.state)).toBe(true)
  }),
)

it.effect("an attach submitted while a pause is unanswered stops the pause and attaches", () =>
  Effect.gen(function* () {
    const session = yield* heldSession("pause")

    const { view } = yield* Effect.gen(function* () {
      const tui = yield* DebugPanes.mountSession

      yield* DebugPanes.submitAttach(DebugSessions.checkoutUrl.href)
      yield* reachRunning(tui)
      yield* TestComponent.press("debug.pause-resume")
      yield* Deferred.await(session.entered)
      yield* DebugPanes.submitAttach(DebugSessions.checkoutUrl.href)

      return yield* settled(tui)
    }).pipe(Effect.provideContext(session.services))

    const attaches = yield* Ref.get(session.attaches)

    expect(attaches).toBe(2)
    expect(view).toEqual(
      SessionView.cases.Attached.make({ dialect: Option.some("Cdp"), pause: Option.none(), problem: Option.none() }),
    )
  }),
)
