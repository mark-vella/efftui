import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Command from "effect/ui/Command"
import * as Component from "effect/ui/Component"
import * as UiSchema from "effect/ui/UiSchema"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import { surfaces } from "@efftui/app/surfaces.ts"
import type { CommandRequests } from "@efftui/commands/CommandRequests.ts"
import { CommandRequest } from "@efftui/commands/CommandRequests.ts"
import { RequestCommand, requestCommandLayer } from "@efftui/commands/RequestCommand.ts"
import { DebugSession, DebugSessionMessage } from "@efftui/debug/DebugSession.ts"
import { DebugControl } from "@efftui/debug/control.ts"
import { debugPane, DebugPaneProps, debugPaneReads } from "@efftui/debug/debug-pane.ts"
import { Debuggee, DebuggeePause } from "@efftui/debug/debuggee.ts"
import * as PanelEffects from "@efftui/debug/panel-effects.ts"
import * as Panel from "@efftui/debug/panel.ts"
import { CurrentFiber, currentFiberIn } from "@efftui/debug/pause.ts"
import { asDebugProblem, orProblem, Problem } from "@efftui/debug/problem.ts"
import * as DebugTree from "@efftui/debug/tree.ts"
import { FiberId } from "@efftui/debugger/EffectDebugger.ts"
import { onCommands } from "@efftui/keymap/KeyCommands.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"

import { fibersDetails, fibersPane, fibersText } from "./pane.ts"
import * as State from "./state.ts"

type Message = typeof FibersMessage.Type

export const FibersMessage = UiSchema.TaggedEnum({
  ...Panel.panelMessages,
  CapturedFibers: { pause: DebuggeePause, nodes: Schema.Array(DebugTree.TreeNode) },
  PressedInterrupt: {},
  CompletedInterruptFiber: {},
  FailedInterruptFiber: { problem: Problem },
})

/** Reads the fibers the debugger tracks. */
class CaptureFibers extends Command.Service<CaptureFibers>()("debug/CaptureFibers", {
  success: FibersMessage,
  mode: "switch",
}) {}

const captureFibersLayer = CaptureFibers.toLayer(
  PanelEffects.capturing({
    read: (authority) => authority.fibers(Option.none()),
    onCaptured: (captured) =>
      FibersMessage.CapturedFibers({ pause: captured.pause, nodes: State.fiberNodes(captured.value) }),
  }),
)

class InterruptFiber extends Command.Service<InterruptFiber>()("debug/InterruptFiber", {
  args: { id: FiberId, pause: DebuggeePause },
  success: FibersMessage,
  mode: "switch",
}) {}

const interruptFiberLayer = InterruptFiber.toLayer(
  Effect.gen(function* () {
    const control = yield* DebugControl
    const services = yield* Effect.context<CommandRequests>()

    return (args) =>
      control.interrupt({ ...args.pause, fiberId: args.id }).pipe(
        asDebugProblem,
        Effect.as(FibersMessage.CompletedInterruptFiber()),
        orProblem((failure) => FibersMessage.FailedInterruptFiber({ problem: failure.problem })),
        Effect.provideContext(services),
      )
  }),
)

const currentFiber = (model: Panel.PanelModel) =>
  Match.value(Panel.phaseOf(model.stage)).pipe(
    Match.when("captured", () => currentFiberIn(model.tree.roots)),
    Match.when("capturing", () => CurrentFiber.cases.Reading.make({})),
    Match.whenOr("waiting", "unavailable", () => CurrentFiber.cases.Unread.make({})),
    Match.exhaustive,
  )

export const FibersPane = OpenTui.component({
  name: "FibersPane",
  props: DebugPaneProps,
  model: Panel.PanelModel,
  message: FibersMessage,
  reads: debugPaneReads,
})
  .make({
    init: () => Panel.startingPanel,
    subscriptions: (pane) => [
      PanelEffects.debuggeeChanges,
      onCommands<Message>(
        pane.props.active
          ? { ...PanelEffects.panelCommands, [CommandMap.fiber_interrupt]: FibersMessage.PressedInterrupt() }
          : {},
      ),
    ],
    update: ($, message) => {
      const { model } = $
      const context = { ...model, facts: $.reads.session.facts }
      const shown = { context, value: model.stage, detailsOf: fibersDetails }

      const maybeRow = Panel.selectedRow({ tree: model.tree, locate: State.locateFiber })

      const request = (requested: CommandRequest) => $.run(RequestCommand.make({ request: requested }))

      const unpaused = () =>
        $.evolve(Panel.unpausedPanel).run(
          Command.interrupt(CaptureFibers),
          Command.interrupt(PanelEffects.LoadNode),
          Command.interrupt(InterruptFiber),
        )

      const captureAgain = (maybeProblem: Option.Option<Problem>) =>
        $.evolve({ problem: maybeProblem, stage: "capturing" }).run(CaptureFibers.make())

      const next = FibersMessage.match(message, {
        ChangedDebuggee: (change) =>
          Debuggee.match(change.debuggee, {
            Detached: unpaused,
            Running: unpaused,
            Paused: (paused) =>
              $.evolve(Panel.pausedPanel(paused.pause)).run(
                Command.interrupt(PanelEffects.LoadNode),
                Command.interrupt(InterruptFiber),
                CaptureFibers.make(),
              ),
          }),
        CapturedFibers: (captured) =>
          $.evolve({
            ...State.recaptured(context, captured.nodes),
            pause: Option.some(captured.pause),
            stage: "captured",
          }),
        PressedInterrupt: () =>
          State.fiberAtCursor(context).pipe(
            Option.filter(() => model.stage === "captured"),
            Option.match({
              onNone: () => $.set(model),
              onSome: (target) => $.evolve({ stage: "interrupting" }).run(InterruptFiber.make(target)),
            }),
          ),
        CompletedInterruptFiber: () => captureAgain(model.problem),
        FailedInterruptFiber: (failed) => captureAgain(Option.some(failed.problem)),
        FailedCapture: (failed) => $.evolve({ problem: Option.some(failed.problem), stage: "unavailable" }),
        LoadedNode: (loaded) =>
          $.evolve({ tree: DebugTree.withLoaded(model.tree, loaded.key, loaded.nodes), stage: "captured" }),
        FailedLoadNode: (failed) => $.evolve({ problem: Option.some(failed.problem), stage: "captured" }),
        MovedCursor: (move) => $.evolve(Panel.cursorMoved(context, move.by)),
        PressedToggle: () => {
          const toggled = Panel.rowToggled(model)

          return $.evolve(toggled.panel).run(...PanelEffects.loading(toggled.load))
        },
        MovedDetails: (move) => $.evolve(Panel.detailsMoved({ ...shown, offset: move.by })),
        PressedCopy: () =>
          request(
            CommandRequest.cases.Copy.make({
              selected: $.props.focus === "details" ? Option.some(Panel.selectedLine(shown)) : maybeRow,
            }),
          ),
        PressedReveal: () => request(CommandRequest.cases.Reveal.make({ selected: maybeRow })),
        ResizedTree: (resize) => $.evolve({ viewport: resize.rows }),
        ResizedBody: (resize) => $.evolve({ body: resize.body }),
      })

      const current = currentFiber(next.model)

      return Equal.equals(current, currentFiber(model))
        ? next
        : next.send(DebugSession, DebugSessionMessage.ChangedCurrentFiber({ current }))
    },
    view: (h, model) => {
      const { facts } = h.reads.session
      const { title } = surfaces.fibers
      const pane = fibersPane({ context: { ...model, facts }, value: model.stage })

      return debugPane({
        h,
        reads: h.reads,
        title: pane.phase === "captured" ? `${title} · ${model.tree.roots.length} tracked` : title,
        text: fibersText,
        focus: h.props.focus,
        pane,
        note: Option.none(),
      })
    },
  })
  .pipe(Component.provide([captureFibersLayer, interruptFiberLayer, PanelEffects.loadNodeLayer, requestCommandLayer]))
