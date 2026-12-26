import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import type { SnapshotFrom } from "xstate"

import { commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import { detailsCopy } from "@efftui/debug/panel.ts"
import { CurrentFiber, PauseNotice } from "@efftui/debug/pause.ts"
import { cursorRow } from "@efftui/debug/tree.ts"
import { RemoteValue } from "@efftui/debugger/EffectDebugger.ts"
import type { Variable } from "@efftui/debugger/EffectDebugger.ts"
import {
  attachedTo as attachedThrough,
  checkoutFibers,
  checkoutSession,
  debugLayers,
} from "@efftui/testing/debug-session.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { createEffectActor, send, waitFor } from "@xstate/effect"

import { fibersPanelMachine } from "./machine.ts"
import { fibersDetails } from "./pane.ts"

const it = testEffect(Layer.mergeAll(commandRequestsLayer, Logger.layer([])))

const variable = (name: string): Variable => ({ name, value: RemoteValue.Primitive({ display: `VALUE-${name}` }) })

const pausedFacts = {
  notice: PauseNotice.cases.Stopped.make({ reason: "other", location: Option.none(), transpiled: false }),
  current: CurrentFiber.cases.Unread.make({}),
  heldElsewhere: false,
}

const seen = (snapshot: SnapshotFrom<typeof fibersPanelMachine>) => ({
  selected: cursorRow(snapshot.context.tree).pipe(
    Option.map(({ node }) => node.label),
    Option.getOrElse(() => "nothing"),
  ),
  copy: detailsCopy({ ...snapshot, detailsOf: fibersDetails }),
})

for (const { where, through } of debugLayers) {
  const attachedTo = (
    session: Parameters<typeof attachedThrough>[0],
    debugging?: Parameters<typeof attachedThrough>[1],
  ) => attachedThrough(session, debugging, through)

  describe(where, () => {
    const recaptureWhileOn = Effect.fnUntraced(function* (
      first: ReadonlyArray<Variable>,
      later: ReadonlyArray<Variable>,
    ) {
      const captures = yield* Ref.make(0)
      const interrupted = yield* Deferred.make<void>()

      const session = attachedTo({
        ...checkoutSession,
        fibers: Ref.getAndUpdate(captures, (count) => count + 1).pipe(
          Effect.map((count) =>
            Array.map(checkoutFibers, (fiber) =>
              fiber.current ? { ...fiber, attributes: count === 0 ? first : later } : fiber,
            ),
          ),
        ),
        interruptFiber: () => Deferred.await(interrupted),
      })

      return yield* Effect.gen(function* () {
        const actor = yield* createEffectActor(fibersPanelMachine)

        yield* send(actor, { type: "FACTS.CHANGED", facts: pausedFacts })
        yield* send(actor, { type: "VIEWPORT.RESIZED", columns: 160, rows: 36 })
        yield* send(actor, { type: "TREE.RESIZED", rows: 30 })
        yield* waitFor(actor, (snapshot) => snapshot.matches("captured"))
        yield* send(actor, { type: "NODE.TOGGLE" })
        yield* send(actor, { type: "FIBER.INTERRUPT" })
        yield* Effect.forEach(Array.range(1, 5), () => send(actor, { type: "CURSOR.NEXT" }), {
          concurrency: 1,
          discard: true,
        })
        yield* Effect.forEach(Array.range(1, 3), () => send(actor, { type: "DETAILS.SCROLL_DOWN" }), {
          concurrency: 1,
          discard: true,
        })

        const before = yield* waitFor(
          actor,
          (snapshot) => snapshot.matches("interrupting") && snapshot.context.details.line === 3,
        )

        yield* Deferred.succeed(interrupted, undefined)

        const after = yield* waitFor(actor, (snapshot) => snapshot.matches("captured") && Ref.getUnsafe(captures) === 2)

        return [seen(before), seen(after)]
      }).pipe(Effect.provide(session))
    })

    describe("a Fibers recapture during a held interrupt", () => {
      it.effect("keeps the selection and the details line on a variable it only reorders", () =>
        Effect.gen(function* () {
          const recaptured = yield* recaptureWhileOn(
            [variable("alpha"), variable("beta")],
            [variable("beta"), variable("alpha")],
          )

          expect(recaptured).toEqual(
            Array.makeBy(2, () => ({ selected: "alpha", copy: Option.some({ name: "alpha", text: "VALUE-alpha" }) })),
          )
        }),
      )

      it.effect("starts the details over on the variable that replaced the selected one", () =>
        Effect.gen(function* () {
          const recaptured = yield* recaptureWhileOn(
            [variable("alpha"), variable("beta")],
            [variable("gamma"), variable("beta")],
          )

          expect(recaptured).toEqual([
            { selected: "alpha", copy: Option.some({ name: "alpha", text: "VALUE-alpha" }) },
            { selected: "gamma", copy: Option.some({ name: "the name", text: "gamma" }) },
          ])
        }),
      )

      it.effect("tells apart variables that share a name and keeps the one it was on", () =>
        Effect.gen(function* () {
          const recaptured = yield* recaptureWhileOn(
            [variable("alpha"), { name: "alpha", value: RemoteValue.Primitive({ display: "SECOND" }) }],
            [variable("alpha"), { name: "alpha", value: RemoteValue.Primitive({ display: "SECOND" }) }],
          )

          expect(Array.map(recaptured, ({ copy }) => copy)).toEqual(
            Array.makeBy(2, () => Option.some({ name: "alpha", text: "VALUE-alpha" })),
          )
        }),
      )
    })

    describe("a Fibers recapture of variables with names the inspector allows", () => {
      it.effect("keeps the selection on a lone surrogate it only reorders", () =>
        Effect.gen(function* () {
          const recaptured = yield* recaptureWhileOn(
            [variable("\ud800"), variable("\udc00"), variable("𐀀")],
            [variable("𐀀"), variable("\udc00"), variable("\ud800")],
          )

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
          const second = { name: "a/b#2", value: RemoteValue.Primitive({ display: "SECOND" }) }

          const recaptured = yield* recaptureWhileOn(
            [variable("a/b#2"), second, variable("b")],
            [variable("b"), variable("a/b#2"), second],
          )

          expect(Array.map(recaptured, ({ copy }) => copy)).toEqual(
            Array.makeBy(2, () => Option.some({ name: "a/b#2", text: "VALUE-a/b#2" })),
          )
        }),
      )

      it.effect("starts the details over when a replacement character replaces the selected name", () =>
        Effect.gen(function* () {
          const recaptured = yield* recaptureWhileOn(
            [variable("\ud800"), variable("b")],
            [variable("�"), variable("b")],
          )

          expect(recaptured).toEqual([
            { selected: "\ud800", copy: Option.some({ name: "\ud800", text: "VALUE-\ud800" }) },
            { selected: "�", copy: Option.some({ name: "the name", text: "�" }) },
          ])
        }),
      )
    })
  })
}
