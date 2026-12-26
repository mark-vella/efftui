import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Ref from "effect/Ref"
import * as Stream from "effect/Stream"
import * as TestHost from "effect/ui/testing/TestHost"

import { commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import { DebugControl } from "@efftui/debug/control.ts"
import { detailsCopy } from "@efftui/debug/panel.ts"
import type { PanelModel } from "@efftui/debug/panel.ts"
import { CurrentFiber, PauseNotice } from "@efftui/debug/pause.ts"
import { cursorRow } from "@efftui/debug/tree.ts"
import { DebugAuthority } from "@efftui/debugger/DebugAuthority.ts"
import * as EffectDebugger from "@efftui/debugger/EffectDebugger.ts"
import * as TestComponent from "@efftui/testing/component.ts"
import { belowSession } from "@efftui/testing/debug-panes.ts"
import * as DebugSessions from "@efftui/testing/debug-session.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { FibersMessage, FibersPane } from "./FibersPane.ts"
import { fibersDetails } from "./pane.ts"

const it = testEffect(Layer.mergeAll(commandRequestsLayer, TestComponent.componentHost, Logger.layer([])))

const mountPane = TestHost.mount(FibersPane.pipe(belowSession), { focus: "main", active: true })

const variable = (name: string): EffectDebugger.Variable => ({
  name,
  value: EffectDebugger.RemoteValue.Primitive({ display: `VALUE-${name}` }),
})

const pausedFacts = {
  notice: PauseNotice.cases.Stopped.make({ reason: "other", location: Option.none(), transpiled: false }),
  current: CurrentFiber.cases.Unread.make({}),
  heldElsewhere: false,
}

const seen = (model: PanelModel) => ({
  selected: cursorRow(model.tree).pipe(
    Option.map((row) => row.node.label),
    Option.getOrElse(() => "nothing"),
  ),
  copy: detailsCopy({ context: { ...model, facts: pausedFacts }, value: model.stage, detailsOf: fibersDetails }),
})

const paused = EffectDebugger.DebuggeeState.Paused({ reason: "other", location: Option.none() })

const afterTheInterrupt = [
  { change: "pauses again", state: paused, shown: (model: PanelModel) => model.stage === "captured" },
  {
    change: "runs again",
    state: EffectDebugger.DebuggeeState.Running(),
    shown: (model: PanelModel) => model.stage === "idle",
  },
]

for (const { where, through } of DebugSessions.debugLayers) {
  const attachedTo = (
    session: Parameters<typeof DebugSessions.attachedTo>[0],
    debugging?: Parameters<typeof DebugSessions.attachedTo>[1],
  ) => DebugSessions.attachedTo(session, debugging, through)

  describe(where, () => {
    const recaptureWhileOn = Effect.fnUntraced(function* (captured: {
      readonly first: ReadonlyArray<EffectDebugger.Variable>
      readonly later: ReadonlyArray<EffectDebugger.Variable>
    }) {
      const captures = yield* Ref.make(0)
      const interrupted = yield* Deferred.make<void>()

      const session = attachedTo({
        ...DebugSessions.checkoutSession,
        fibers: Ref.getAndUpdate(captures, (count) => count + 1).pipe(
          Effect.map((count) =>
            Array.map(DebugSessions.checkoutFibers, (fiber) =>
              fiber.current ? { ...fiber, attributes: count === 0 ? captured.first : captured.later } : fiber,
            ),
          ),
        ),
        interruptFiber: () => Deferred.await(interrupted),
      })

      return yield* Effect.gen(function* () {
        const pane = yield* mountPane

        pane.send(FibersMessage.ResizedBody({ body: { columns: 160, rows: 36 } }))
        pane.send(FibersMessage.ResizedTree({ rows: 30 }))
        yield* TestComponent.reach(pane, (model) => model.stage === "captured")
        yield* TestComponent.press("tree.toggle", "fiber.interrupt")
        yield* TestComponent.press("tree.down", "tree.down", "tree.down", "tree.down", "tree.down")
        yield* TestComponent.press("details.down", "details.down", "details.down")

        const before = yield* TestComponent.reach(
          pane,
          (model) => model.stage === "interrupting" && model.details.line === 3,
        )

        yield* Deferred.succeed(interrupted, undefined)

        const after = yield* TestComponent.reach(
          pane,
          (model) => model.stage === "captured" && Ref.getUnsafe(captures) === 2,
        )

        return [seen(before), seen(after)]
      }).pipe(Effect.provide(session))
    })

    describe("a Fibers recapture during a held interrupt", () => {
      it.effect("keeps the selection and the details line on a variable it only reorders", () =>
        Effect.gen(function* () {
          const recaptured = yield* recaptureWhileOn({
            first: [variable("alpha"), variable("beta")],
            later: [variable("beta"), variable("alpha")],
          })

          expect(recaptured).toEqual(
            Array.makeBy(2, () => ({ selected: "alpha", copy: Option.some({ name: "alpha", text: "VALUE-alpha" }) })),
          )
        }),
      )

      it.effect("starts the details over on the variable that replaced the selected one", () =>
        Effect.gen(function* () {
          const recaptured = yield* recaptureWhileOn({
            first: [variable("alpha"), variable("beta")],
            later: [variable("gamma"), variable("beta")],
          })

          expect(recaptured).toEqual([
            { selected: "alpha", copy: Option.some({ name: "alpha", text: "VALUE-alpha" }) },
            { selected: "gamma", copy: Option.some({ name: "the name", text: "gamma" }) },
          ])
        }),
      )

      it.effect("tells apart variables that share a name and keeps the one it was on", () =>
        Effect.gen(function* () {
          const recaptured = yield* recaptureWhileOn({
            first: [
              variable("alpha"),
              { name: "alpha", value: EffectDebugger.RemoteValue.Primitive({ display: "SECOND" }) },
            ],
            later: [
              variable("alpha"),
              { name: "alpha", value: EffectDebugger.RemoteValue.Primitive({ display: "SECOND" }) },
            ],
          })

          expect(Array.map(recaptured, (pane) => pane.copy)).toEqual(
            Array.makeBy(2, () => Option.some({ name: "alpha", text: "VALUE-alpha" })),
          )
        }),
      )
    })

    describe("a Fibers recapture of variables with names the inspector allows", () => {
      it.effect("keeps the selection on a lone surrogate it only reorders", () =>
        Effect.gen(function* () {
          const recaptured = yield* recaptureWhileOn({
            first: [variable("\ud800"), variable("\udc00"), variable("𐀀")],
            later: [variable("𐀀"), variable("\udc00"), variable("\ud800")],
          })

          expect(recaptured).toEqual(
            Array.makeBy(2, () => ({
              selected: "\ud800",
              copy: Option.some({ name: "\ud800", text: "VALUE-\ud800" }),
            })),
          )
        }),
      )

      it.effect("keeps the first of two repeated names beside an ordinary sibling", () =>
        Effect.gen(function* () {
          const second = { name: "a/b#2", value: EffectDebugger.RemoteValue.Primitive({ display: "SECOND" }) }

          const recaptured = yield* recaptureWhileOn({
            first: [variable("a/b#2"), second, variable("b")],
            later: [variable("b"), variable("a/b#2"), second],
          })

          expect(Array.map(recaptured, (pane) => pane.copy)).toEqual(
            Array.makeBy(2, () => Option.some({ name: "a/b#2", text: "VALUE-a/b#2" })),
          )
        }),
      )

      it.effect("starts the details over when a replacement character replaces the selected name", () =>
        Effect.gen(function* () {
          const recaptured = yield* recaptureWhileOn({
            first: [variable("\ud800"), variable("b")],
            later: [variable("�"), variable("b")],
          })

          expect(recaptured).toEqual([
            { selected: "\ud800", copy: Option.some({ name: "\ud800", text: "VALUE-\ud800" }) },
            { selected: "�", copy: Option.some({ name: "the name", text: "�" }) },
          ])
        }),
      )
    })

    for (const resumed of afterTheInterrupt) {
      it.effect(`an interrupt that fails after the program ${resumed.change} leaves no problem on the pane`, () =>
        Effect.gen(function* () {
          const states = yield* Queue.unbounded<EffectDebugger.DebuggeeState>()
          const entered = yield* Deferred.make<void>()
          const release = yield* Deferred.make<void>()

          const session = DebugSessions.debugOver(
            {
              ...DebugSessions.checkoutSession,
              state: Stream.fromQueue(states),
              interruptFiber: () =>
                Deferred.succeed(entered, undefined).pipe(
                  Effect.andThen(Deferred.await(release)),
                  Effect.andThen(
                    Effect.fail(
                      EffectDebugger.InstrumentationFailed.make({
                        operation: "interruptFiber",
                        detail: "late rejection",
                      }),
                    ),
                  ),
                ),
            },
            through,
          )

          const context = yield* Layer.build(session)

          const settled = yield* Effect.gen(function* () {
            const pane = yield* mountPane

            yield* DebugControl.use((control) => control.attach(DebugSessions.checkoutUrl))
            yield* Queue.offer(states, paused)
            const first = yield* TestComponent.reach(pane, (model) => model.stage === "captured")

            yield* TestComponent.press("fiber.interrupt")
            yield* Deferred.await(entered)
            yield* Queue.offer(states, resumed.state)
            yield* TestComponent.reach(pane, (model) => resumed.shown(model) && !Equal.equals(model.pause, first.pause))
            yield* Deferred.succeed(release, undefined)
            yield* DebugAuthority.use((authority) => authority.status)

            return yield* TestComponent.reach(pane, resumed.shown)
          }).pipe(Effect.provideContext(context))

          expect(settled.problem).toEqual(Option.none())
        }),
      )
    }
  })
}
