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
import * as TestHost from "effect/ui/testing/TestHost"

import { commandRequestsLayer } from "@efftui/commands/CommandRequests.ts"
import { DebugControl } from "@efftui/debug/control.ts"
import { fittedForm, noticeForms } from "@efftui/debug/notice-forms.ts"
import * as PauseNotices from "@efftui/debug/pause.ts"
import { SessionView } from "@efftui/debug/session.ts"
import { DebuggeeState, InstrumentationFailed } from "@efftui/debugger/EffectDebugger.ts"
import { InspectorCommandFailed, InspectorError } from "@efftui/debugger/InspectorClient.ts"
import * as TestComponent from "@efftui/testing/component.ts"
import { belowSession } from "@efftui/testing/debug-panes.ts"
import * as DebugSessions from "@efftui/testing/debug-session.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { BreakpointsPane } from "./BreakpointsPane.ts"
import { defectCheck } from "./state.ts"
import type { BreakpointsModel } from "./state.ts"

const it = testEffect(Layer.mergeAll(commandRequestsLayer, TestComponent.componentHost, Logger.layer([])))

const mountPane = TestHost.mount(BreakpointsPane.pipe(belowSession), { focus: "main", active: true })

const pausedAt = { path: "/app/src/order.ts", line: 3, column: 1 }

const paused = DebuggeeState.Paused({ reason: "other", location: Option.some(pausedAt) })

const attached = SessionView.cases.Attached.make({
  dialect: Option.some("Cdp"),
  pause: Option.some({ reason: "other", location: Option.some(pausedAt) }),
  problem: Option.none(),
})

const keys = { pause: Option.some("ctrl+x d p"), attach: Option.some("ctrl+x d a") }

const settingRow = (model: BreakpointsModel) => Option.map(Array.head(model.tree.roots), (row) => row.label)

const phaseName = (model: BreakpointsModel) =>
  Option.getOrElse(
    Array.findFirst(["captured", "unavailable"] as const, (stage) => model.stage === stage),
    (): string => "busy",
  )

for (const { where, through } of DebugSessions.debugLayers) {
  const attachedTo = (
    session: Parameters<typeof DebugSessions.attachedTo>[0],
    debugging?: Parameters<typeof DebugSessions.attachedTo>[1],
  ) => DebugSessions.attachedTo(session, debugging, through)

  const debugOver = (session: Parameters<typeof DebugSessions.debugOver>[0]) =>
    DebugSessions.debugOver(session, through)

  describe(where, () => {
    const revealFails = attachedTo(
      {
        ...DebugSessions.checkoutSession,
        takePauseReveal: Effect.fail(
          InstrumentationFailed.make({ operation: "takePauseReveal", detail: "injected evaluate rejection" }),
        ),
      },
      { state: paused },
    )

    describe("a pause whose defect read fails", () => {
      it.effect("keeps its reason, its location and the failure, and never reads as a pause without a defect", () =>
        Effect.gen(function* () {
          const pane = yield* mountPane
          const failed = yield* TestComponent.reach(pane, (model) => model.stage === "unavailable")
          const notice = PauseNotices.pauseNotice(attached, defectCheck(failed))
          const shown = Array.map([80, 40, 30], (columns) => fittedForm(noticeForms(notice, keys), columns).text)

          expect(notice).toEqual(
            PauseNotices.PauseNotice.cases.Unchecked.make({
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

    const heldSession = Effect.fnUntraced(function* (maybeFailing: Option.Option<Step> = Option.none()) {
      const states = yield* Queue.unbounded<DebuggeeState>()
      const sets = yield* Ref.make<ReadonlyArray<boolean>>([])
      const held = yield* Deferred.make<void>()

      const rejected = (operation: string) =>
        Deferred.await(held).pipe(
          Effect.andThen(Effect.fail(InstrumentationFailed.make({ operation, detail: "held rejection" }))),
        )

      const fails = (step: Step) => Option.contains(maybeFailing, step)

      const session = debugOver({
        ...DebugSessions.checkoutSession,
        state: Stream.fromQueue(states),
        setPauseOnDefects: (enabled) => Ref.update(sets, (made) => [...made, enabled]).pipe(Effect.as(enabled)),
        takePauseReveal: Match.value(maybeFailing).pipe(
          Match.when(Option.isNone, () =>
            Deferred.await(held).pipe(Effect.andThen(DebugSessions.checkoutSession.takePauseReveal)),
          ),
          Match.orElse(() =>
            fails("capture") ? rejected("takePauseReveal") : DebugSessions.checkoutSession.takePauseReveal,
          ),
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
            : DebugSessions.checkoutSession.children(objectId),
      })

      const context = yield* Layer.build(session)
      const pane = yield* mountPane.pipe(Effect.provideContext(context))

      const attach = DebugControl.use((control) => control.attach(DebugSessions.checkoutUrl)).pipe(
        Effect.provideContext(context),
      )

      const setPauseOnDefects = (request: Parameters<DebugControl["Service"]["setPauseOnDefects"]>[0]) =>
        DebugControl.use((control) => control.setPauseOnDefects(request)).pipe(Effect.provideContext(context))

      return { pane, sets, held, states, attach, setPauseOnDefects }
    })

    describe("pause on defects", () => {
      it.effect("a toggle pressed while the pause is still being read runs once the read settles", () =>
        Effect.gen(function* () {
          const session = yield* heldSession()

          yield* session.attach
          yield* Queue.offer(session.states, paused)
          yield* TestComponent.reach(session.pane, (model) => model.stage === "capturing")
          yield* TestComponent.press("debug.pause-on-defects")
          yield* Deferred.succeed(session.held, undefined)

          const settled = yield* TestComponent.reach(
            session.pane,
            (model) => model.stage === "captured" && Option.contains(model.pauseOnDefects, true),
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
          yield* TestComponent.reach(session.pane, (model) => model.stage === "capturing")
          yield* TestComponent.press("debug.pause-on-defects")
          yield* TestComponent.press("debug.pause-on-defects")
          yield* Deferred.succeed(session.held, undefined)

          const settled = yield* TestComponent.reach(session.pane, (model) => model.stage === "captured")

          const sets = yield* Ref.get(session.sets)
          expect([settingRow(settled), sets, settled.toggleRequested]).toEqual([
            Option.some("☐ Pause debug on defects"),
            [],
            false,
          ])
        }),
      )

      it.effect("a toggle while nothing is attached does nothing", () =>
        Effect.gen(function* () {
          const session = yield* heldSession()

          yield* TestComponent.press("debug.pause-on-defects")
          yield* session.attach
          yield* Queue.offer(session.states, DebuggeeState.Running())

          const running = yield* TestComponent.reach(
            session.pane,
            (model) => model.stage === "captured" && Option.isSome(model.pauseOnDefects),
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
          yield* TestComponent.reach(session.pane, (model) => Option.contains(model.pauseOnDefects, false))
          yield* session.setPauseOnDefects({ attachmentGeneration, enabled: true })

          const shown = yield* TestComponent.reach(session.pane, (model) => Option.contains(model.pauseOnDefects, true))

          const sets = yield* Ref.get(session.sets)
          expect([settingRow(shown), sets]).toEqual([Option.some("☑ Pause debug on defects"), [true]])
        }),
      )
    })

    const startStep = (step: Step, session: Effect.Success<ReturnType<typeof heldSession>>) =>
      Match.value(step).pipe(
        Match.when("capture", () =>
          Queue.offer(session.states, paused).pipe(
            Effect.andThen(TestComponent.reach(session.pane, (model) => model.stage === "capturing")),
          ),
        ),
        Match.when("expand", () =>
          Queue.offer(session.states, paused).pipe(
            Effect.andThen(
              TestComponent.reach(session.pane, (model) => model.stage === "captured" && Option.isSome(model.reveal)),
            ),
            Effect.andThen(TestComponent.press("tree.down")),
            Effect.andThen(TestComponent.press("tree.toggle")),
            Effect.andThen(TestComponent.reach(session.pane, (model) => model.stage === "expanding")),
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
                (count) =>
                  TestComponent.press("debug.pause-on-defects").pipe(
                    Effect.andThen(
                      TestComponent.reach(session.pane, (model) => model.toggleRequested === (count % 2 === 1)),
                    ),
                  ),
                { concurrency: 1, discard: true },
              )
              yield* Deferred.succeed(session.held, undefined)

              const failed = yield* TestComponent.reach(
                session.pane,
                (model) =>
                  phaseName(model) !== "busy" && Option.contains(model.pauseOnDefects, settles[1].length === 1),
              )

              const setsAfterFailure = yield* Ref.get(session.sets)
              const enabledAfterFailure = settles[1].length === 1

              yield* TestComponent.press("debug.pause-on-defects")

              const later = yield* TestComponent.reach(
                session.pane,
                (model) => model.stage === "captured" && Option.contains(model.pauseOnDefects, !enabledAfterFailure),
              )

              expect([phaseName(failed), setsAfterFailure, settingRow(failed)]).toEqual([...settles])
              expect(failed.toggleRequested).toBe(false)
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
          yield* TestComponent.press("debug.pause-on-defects")
          yield* TestComponent.reach(session.pane, (model) => model.toggleRequested)
          yield* Deferred.succeed(session.held, undefined)

          const toggled = yield* TestComponent.reach(
            session.pane,
            (model) => model.stage === "captured" && Option.contains(model.pauseOnDefects, true),
          )

          expect(defectCheck(toggled)).toEqual(
            PauseNotices.DefectCheck.cases.Failed.make({
              problem: Option.some("the Effect instrumentation failed in takePauseReveal: held rejection"),
            }),
          )
        }),
      )
    })
  })
}

it.effect("two toggles in one read ask an agent that holds the debugger once", () =>
  Effect.gen(function* () {
    const asked = yield* Ref.make(0)

    const counted = Layer.effect(
      DebugControl,
      DebugControl.use((control) =>
        Effect.succeed({
          ...control,
          setPauseOnDefects: (request: Parameters<typeof control.setPauseOnDefects>[0]) =>
            Ref.update(asked, (count) => count + 1).pipe(Effect.andThen(control.setPauseOnDefects(request))),
        }),
      ),
    ).pipe(Layer.provideMerge(DebugSessions.heldByAgent(DebugSessions.checkoutSession)))

    const refused = yield* Effect.gen(function* () {
      const pane = yield* mountPane

      yield* TestComponent.reach(pane, (model) => model.stage === "captured")
      yield* TestComponent.press("debug.pause-on-defects", "debug.pause-on-defects")

      return yield* TestComponent.reach(pane, (model) => Option.isSome(model.problem))
    }).pipe(Effect.provide(counted))

    const count = yield* Ref.get(asked)

    expect(count).toBe(1)
    expect(refused.stage).toBe("captured")
  }),
)
