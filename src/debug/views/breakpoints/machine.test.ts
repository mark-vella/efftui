import { describe, expect } from "bun:test"
import * as Array from "effect/Array"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Queue from "effect/Queue"
import * as Ref from "effect/Ref"
import * as Stream from "effect/Stream"

import { commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import { fittedForm, noticeForms } from "@efftui/debug/SessionNotice.tsx"
import { DebugControl } from "@efftui/debug/control.ts"
import { DefectCheck, PauseNotice, pauseNotice } from "@efftui/debug/pause.ts"
import { SessionView } from "@efftui/debug/session.ts"
import { DebuggeeState, InstrumentationFailed } from "@efftui/debugger/EffectDebugger.ts"
import { InspectorCommandFailed, InspectorError } from "@efftui/debugger/InspectorClient.ts"
import {
  attachedTo as attachedThrough,
  checkoutSession,
  checkoutUrl,
  debugOver as debugOverThrough,
  debugLayers,
} from "@efftui/testing/debug-session.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { createEffectActor, send, waitFor } from "@xstate/effect"

import { breakpointsPanelMachine } from "./machine.ts"
import { defectCheck } from "./state.ts"

const it = testEffect(Layer.mergeAll(commandRequestsLayer, Logger.layer([])))

const pausedAt = { path: "/app/src/order.ts", line: 3, column: 1 }

const paused = DebuggeeState.Paused({ reason: "other", location: Option.some(pausedAt) })

const attached = SessionView.cases.Attached.make({
  dialect: Option.some("Cdp"),
  pause: Option.some({ reason: "other", location: Option.some(pausedAt) }),
  problem: Option.none(),
})

const keys = { pause: Option.some("ctrl+x d p"), attach: Option.some("ctrl+x d a") }

const settingRow = (snapshot: {
  readonly context: { readonly tree: { readonly roots: ReadonlyArray<{ readonly label: string }> } }
}) => Option.map(Array.head(snapshot.context.tree.roots), (row) => row.label)

const phaseName = (snapshot: { readonly matches: (state: "captured" | "unavailable") => boolean }) =>
  Option.getOrElse(
    Array.findFirst(["captured", "unavailable"] as const, (state) => snapshot.matches(state)),
    (): string => "busy",
  )

for (const { where, through } of debugLayers) {
  const attachedTo = (
    session: Parameters<typeof attachedThrough>[0],
    debugging?: Parameters<typeof attachedThrough>[1],
  ) => attachedThrough(session, debugging, through)

  const debugOver = (session: Parameters<typeof debugOverThrough>[0]) => debugOverThrough(session, through)

  describe(where, () => {
    const revealFails = attachedTo(
      {
        ...checkoutSession,
        takePauseReveal: Effect.fail(
          InstrumentationFailed.make({ operation: "takePauseReveal", detail: "injected evaluate rejection" }),
        ),
      },
      { state: paused },
    )

    describe("a pause whose defect read fails", () => {
      it.effect("keeps its reason, its location and the failure, and never reads as a pause without a defect", () =>
        Effect.gen(function* () {
          const actor = yield* createEffectActor(breakpointsPanelMachine)
          const failed = yield* waitFor(actor, (snapshot) => snapshot.matches("unavailable"))
          const notice = pauseNotice(attached, defectCheck(failed))
          const shown = Array.map([80, 40, 30], (columns) => fittedForm(noticeForms(notice, keys), columns).text)

          expect(notice).toEqual(
            PauseNotice.cases.Unchecked.make({
              reason: "other",
              location: Option.some(pausedAt),
              problem: Option.some("the Effect instrumentation failed in takePauseReveal: injected evaluate rejection"),
            }),
          )
          expect(shown).toEqual([
            "Paused (other) at order.ts:3:1; defect check failed.",
            "Paused (other); defect check failed.",
            "Paused; defect check failed.",
          ])
        }).pipe(Effect.provide(revealFails)),
      )
    })

    type Step = "capture" | "expand"

    const heldSession = Effect.fnUntraced(function* (failing: Option.Option<Step> = Option.none()) {
      const states = yield* Queue.unbounded<DebuggeeState>()
      const sets = yield* Ref.make<ReadonlyArray<boolean>>([])
      const held = yield* Deferred.make<void>()

      const rejected = (operation: string) =>
        Deferred.await(held).pipe(
          Effect.andThen(Effect.fail(InstrumentationFailed.make({ operation, detail: "held rejection" }))),
        )

      const fails = (step: Step) => Option.contains(failing, step)

      const session = debugOver({
        ...checkoutSession,
        state: Stream.fromQueue(states),
        setPauseOnDefects: (enabled) => Ref.update(sets, (made) => [...made, enabled]).pipe(Effect.as(enabled)),
        takePauseReveal: Match.value(failing).pipe(
          Match.when(Option.isNone, () => Deferred.await(held).pipe(Effect.andThen(checkoutSession.takePauseReveal))),
          Match.orElse(() => (fails("capture") ? rejected("takePauseReveal") : checkoutSession.takePauseReveal)),
        ),
        children: (objectId) =>
          fails("expand")
            ? Deferred.await(held).pipe(
                Effect.andThen(
                  Effect.fail(
                    InspectorError.make({
                      reason: InspectorCommandFailed.make({
                        method: "Runtime.getProperties",
                        code: Option.none(),
                        detail: Option.some("held rejection"),
                      }),
                    }),
                  ),
                ),
              )
            : checkoutSession.children(objectId),
      })

      const context = yield* Layer.build(session)
      const actor = yield* createEffectActor(breakpointsPanelMachine).pipe(Effect.provideContext(context))
      const attach = DebugControl.use((control) => control.attach(checkoutUrl)).pipe(Effect.provideContext(context))

      const setPauseOnDefects = (request: Parameters<DebugControl["Service"]["setPauseOnDefects"]>[0]) =>
        DebugControl.use((control) => control.setPauseOnDefects(request)).pipe(Effect.provideContext(context))

      return { actor, sets, held, states, attach, setPauseOnDefects }
    })

    describe("pause on defects", () => {
      it.effect("a toggle pressed while the pause is still being read runs once the read settles", () =>
        Effect.gen(function* () {
          const session = yield* heldSession()

          yield* session.attach
          yield* Queue.offer(session.states, paused)
          yield* waitFor(session.actor, (snapshot) => snapshot.matches("capturing"))
          yield* send(session.actor, { type: "PAUSE_ON_DEFECTS.TOGGLE" })
          yield* Deferred.succeed(session.held, undefined)

          const settled = yield* waitFor(
            session.actor,
            (snapshot) => snapshot.matches("captured") && Option.contains(snapshot.context.pauseOnDefects, true),
          )

          const sets = yield* Ref.get(session.sets)
          expect([settingRow(settled), sets]).toEqual([Option.some("☑ Pause debug on defects"), [true]])
        }),
      )

      it.effect("two toggles pressed during the read cancel out", () =>
        Effect.gen(function* () {
          const session = yield* heldSession()

          yield* session.attach
          yield* Queue.offer(session.states, paused)
          yield* waitFor(session.actor, (snapshot) => snapshot.matches("capturing"))
          yield* send(session.actor, { type: "PAUSE_ON_DEFECTS.TOGGLE" })
          yield* send(session.actor, { type: "PAUSE_ON_DEFECTS.TOGGLE" })
          yield* Deferred.succeed(session.held, undefined)

          const settled = yield* waitFor(session.actor, (snapshot) => snapshot.matches("captured"))

          const sets = yield* Ref.get(session.sets)
          expect([settingRow(settled), sets, settled.context.toggleRequested]).toEqual([
            Option.some("☐ Pause debug on defects"),
            [],
            false,
          ])
        }),
      )

      it.effect("a toggle while nothing is attached does nothing", () =>
        Effect.gen(function* () {
          const session = yield* heldSession()

          yield* send(session.actor, { type: "PAUSE_ON_DEFECTS.TOGGLE" })
          yield* session.attach
          yield* Queue.offer(session.states, DebuggeeState.Running())

          const running = yield* waitFor(
            session.actor,
            (snapshot) => snapshot.matches("captured") && Option.isSome(snapshot.context.pauseOnDefects),
          )

          const sets = yield* Ref.get(session.sets)
          expect([settingRow(running), sets]).toEqual([Option.some("☐ Pause debug on defects"), []])
        }),
      )

      it.effect("shows the setting the debugger holds, whoever changed it", () =>
        Effect.gen(function* () {
          const session = yield* heldSession()

          const { attachmentGeneration } = yield* session.attach
          yield* Queue.offer(session.states, DebuggeeState.Running())
          yield* waitFor(session.actor, (snapshot) => Option.contains(snapshot.context.pauseOnDefects, false))
          yield* session.setPauseOnDefects({ attachmentGeneration, enabled: true })

          const shown = yield* waitFor(session.actor, (snapshot) =>
            Option.contains(snapshot.context.pauseOnDefects, true),
          )

          const sets = yield* Ref.get(session.sets)
          expect([settingRow(shown), sets]).toEqual([Option.some("☑ Pause debug on defects"), [true]])
        }),
      )
    })

    const startStep = (step: Step, session: Effect.Success<ReturnType<typeof heldSession>>) =>
      Match.value(step).pipe(
        Match.when("capture", () =>
          Queue.offer(session.states, paused).pipe(
            Effect.andThen(waitFor(session.actor, (snapshot) => snapshot.matches("capturing"))),
          ),
        ),
        Match.when("expand", () =>
          Queue.offer(session.states, paused).pipe(
            Effect.andThen(
              waitFor(
                session.actor,
                (snapshot) => snapshot.matches("captured") && Option.isSome(snapshot.context.reveal),
              ),
            ),
            Effect.andThen(send(session.actor, { type: "CURSOR.NEXT" })),
            Effect.andThen(send(session.actor, { type: "NODE.TOGGLE" })),
            Effect.andThen(waitFor(session.actor, (snapshot) => snapshot.matches("expanding"))),
          ),
        ),
        Match.exhaustive,
      )

    const toggleCases = [
      { step: "capture", presses: 1, settles: ["captured", [true], Option.some("☑ Pause debug on defects")] },
      { step: "capture", presses: 2, settles: ["unavailable", [], Option.some("☐ Pause debug on defects")] },
      { step: "expand", presses: 1, settles: ["captured", [true], Option.some("☑ Pause debug on defects")] },
      { step: "expand", presses: 2, settles: ["captured", [], Option.some("☐ Pause debug on defects")] },
    ] as const

    describe("pause on defects pressed while a read fails", () => {
      for (const { step, presses, settles } of toggleCases) {
        it.effect(
          `${presses} press${presses === 1 ? "" : "es"} during a failed ${step} toggle${presses === 1 ? "s once" : " nothing"}, and a later press toggles once`,
          () =>
            Effect.gen(function* () {
              const session = yield* heldSession(Option.some(step))

              yield* session.attach
              yield* startStep(step, session)
              yield* Effect.forEach(
                Array.range(1, presses),
                (press) =>
                  send(session.actor, { type: "PAUSE_ON_DEFECTS.TOGGLE" }).pipe(
                    Effect.andThen(
                      waitFor(session.actor, (snapshot) => snapshot.context.toggleRequested === (press % 2 === 1)),
                    ),
                  ),
                { concurrency: 1, discard: true },
              )
              yield* Deferred.succeed(session.held, undefined)

              const failed = yield* waitFor(
                session.actor,
                (snapshot) =>
                  phaseName(snapshot) !== "busy" &&
                  Option.contains(snapshot.context.pauseOnDefects, settles[1].length === 1),
              )

              const setsAfterFailure = yield* Ref.get(session.sets)
              const enabledAfterFailure = settles[1].length === 1

              yield* send(session.actor, { type: "PAUSE_ON_DEFECTS.TOGGLE" })

              const later = yield* waitFor(
                session.actor,
                (snapshot) =>
                  snapshot.matches("captured") &&
                  Option.contains(snapshot.context.pauseOnDefects, !enabledAfterFailure),
              )

              expect([phaseName(failed), setsAfterFailure, settingRow(failed)]).toEqual([...settles])
              expect(failed.context.toggleRequested).toBe(false)
              const sets = yield* Ref.get(session.sets)
              expect([sets, settingRow(later)]).toEqual([
                [...settles[1], !enabledAfterFailure],
                Option.some(enabledAfterFailure ? "☐ Pause debug on defects" : "☑ Pause debug on defects"),
              ])
            }),
        )
      }

      it.effect("a press that ran after the defect check failed still reports the check as failed", () =>
        Effect.gen(function* () {
          const session = yield* heldSession(Option.some("capture"))

          yield* session.attach
          yield* startStep("capture", session)
          yield* send(session.actor, { type: "PAUSE_ON_DEFECTS.TOGGLE" })
          yield* waitFor(session.actor, (snapshot) => snapshot.context.toggleRequested)
          yield* Deferred.succeed(session.held, undefined)

          const toggled = yield* waitFor(
            session.actor,
            (snapshot) => snapshot.matches("captured") && Option.contains(snapshot.context.pauseOnDefects, true),
          )

          expect(defectCheck(toggled)).toEqual(
            DefectCheck.cases.Failed.make({
              problem: Option.some("the Effect instrumentation failed in takePauseReveal: held rejection"),
            }),
          )
        }),
      )
    })
  })
}
