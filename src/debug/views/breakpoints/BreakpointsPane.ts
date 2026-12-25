import * as Effect from "effect/Effect"
import * as Equal from "effect/Equal"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as Command from "effect/ui/Command"
import * as Component from "effect/ui/Component"
import * as Subscription from "effect/ui/Subscription"
import * as UiSchema from "effect/ui/UiSchema"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import { surfaces } from "@efftui/app/surfaces.ts"
import type { CommandRequests } from "@efftui/commands/CommandRequests.ts"
import { CommandRequest } from "@efftui/commands/CommandRequests.ts"
import { RequestCommand, requestCommandLayer } from "@efftui/commands/RequestCommand.ts"
import { DebugSession, DebugSessionMessage } from "@efftui/debug/DebugSession.ts"
import { DebugControl } from "@efftui/debug/control.ts"
import { debugPane, DebugPaneProps, debugPaneReads } from "@efftui/debug/debug-pane.ts"
import { Debuggee, DebuggeePause, pauseOnDefectsSettings } from "@efftui/debug/debuggee.ts"
import * as PanelEffects from "@efftui/debug/panel-effects.ts"
import * as Panel from "@efftui/debug/panel.ts"
import { asDebugProblem, orProblem, Problem } from "@efftui/debug/problem.ts"
import * as DebugTree from "@efftui/debug/tree.ts"
import { AttachmentGeneration } from "@efftui/debugger/DebugAuthority.ts"
import { onCommands } from "@efftui/keymap/KeyCommands.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"

import { breakpointsDetails, breakpointsPane, breakpointsText } from "./pane.ts"
import * as State from "./state.ts"

type Message = typeof BreakpointsMessage.Type

export const BreakpointsMessage = UiSchema.TaggedEnum({
  ...Panel.panelMessages,
  CapturedReveal: { pause: DebuggeePause, reveal: State.Reveal },
  ChangedPauseOnDefects: { enabled: Schema.Option(Schema.Boolean) },
  PressedPauseOnDefects: {},
  CompletedSetPauseOnDefects: {},
  FailedSetPauseOnDefects: { problem: Problem },
})

export type BreakpointsModel = typeof BreakpointsModel.Type

export const BreakpointsModel = Schema.Struct({
  ...Panel.PanelModel.fields,
  attachment: Schema.Option(AttachmentGeneration),
  pauseOnDefects: Schema.Option(Schema.Boolean),
  /** Whether to turn the setting over once the pane is done with what it does now. */
  toggleRequested: Schema.Boolean,
  reveal: Schema.Option(State.Reveal),
})

/** Reads the value of the defect the program paused on. */
class CaptureReveal extends Command.Service<CaptureReveal>()("debug/CaptureReveal", {
  success: BreakpointsMessage,
  mode: "switch",
}) {}

const captureRevealLayer = CaptureReveal.toLayer(
  PanelEffects.capturing({
    read: (authority) => authority.reveal(Option.none()),
    onCaptured: (captured) =>
      BreakpointsMessage.CapturedReveal({
        pause: captured.pause,
        reveal: {
          location: captured.value.location,
          values: DebugTree.variableNodes(captured.value.values, "reveal"),
        },
      }),
  }),
)

class SetPauseOnDefects extends Command.Service<SetPauseOnDefects>()("debug/SetPauseOnDefects", {
  args: { attachmentGeneration: AttachmentGeneration, enabled: Schema.Boolean },
  success: BreakpointsMessage,
  mode: "switch",
}) {}

const setPauseOnDefectsLayer = SetPauseOnDefects.toLayer(
  Effect.gen(function* () {
    const control = yield* DebugControl
    const services = yield* Effect.context<CommandRequests>()

    return (setting) =>
      control.setPauseOnDefects(setting).pipe(
        asDebugProblem,
        Effect.as(BreakpointsMessage.CompletedSetPauseOnDefects()),
        orProblem((failure) => BreakpointsMessage.FailedSetPauseOnDefects({ problem: failure.problem })),
        Effect.provideContext(services),
      )
  }),
)

const pauseOnDefectsChanges = Subscription.make(
  "debug/pauseOnDefects",
  Stream.map(pauseOnDefectsSettings, (enabled) => BreakpointsMessage.ChangedPauseOnDefects({ enabled })),
)

type Step = Component.Step<BreakpointsModel, Message, never>

const checkOf = (model: BreakpointsModel) => State.defectCheck({ context: model, value: model.stage })

const turnedOver = (step: Step, stage: Panel.PanelState) =>
  Option.match(State.toggleOf(step.model), {
    onNone: () => step.evolve({ toggleRequested: false, stage }),
    onSome: (setting) =>
      step.evolve({ toggleRequested: false, stage: "toggling" }).run(SetPauseOnDefects.make(setting)),
  })

export const BreakpointsPane = OpenTui.component({
  name: "BreakpointsPane",
  props: DebugPaneProps,
  model: BreakpointsModel,
  message: BreakpointsMessage,
  reads: debugPaneReads,
})
  .make({
    init: () => ({ ...Panel.startingPanel, ...State.detached }),
    subscriptions: (pane) => [
      PanelEffects.debuggeeChanges,
      pauseOnDefectsChanges,
      onCommands<Message>({
        ...(pane.props.active && PanelEffects.panelCommands),
        [CommandMap.debug_pause_on_defects]: BreakpointsMessage.PressedPauseOnDefects(),
      }),
    ],
    update: ($, message) => {
      const { model } = $
      const context = { ...model, facts: $.reads.session.facts }
      const shown = { context, value: model.stage, detailsOf: breakpointsDetails }

      const maybeRow = Panel.selectedRow({ tree: model.tree, locate: () => State.locateDefect(context) })

      const request = (requested: CommandRequest) => $.run(RequestCommand.make({ request: requested }))

      /** What the pane did ends here, whether it is done or not. */
      const stopped = () =>
        $.run(
          Command.interrupt(CaptureReveal),
          Command.interrupt(PanelEffects.LoadNode),
          Command.interrupt(SetPauseOnDefects),
        )

      /** Goes to `stage`, or first turns the setting over when that was asked for in the meantime. */
      const settled = (step: Step, stage: Panel.PanelState) =>
        model.toggleRequested ? turnedOver(step, stage) : step.evolve({ stage })

      const next = BreakpointsMessage.match(message, {
        ChangedDebuggee: (change) =>
          Debuggee.match(change.debuggee, {
            Detached: () => stopped().evolve({ ...State.detached, stage: "idle" }),
            Running: (running) =>
              settled(
                stopped().evolve({
                  ...State.rebuilt({ ...context, reveal: Option.none() }),
                  pause: Option.none(),
                  attachment: Option.some(running.attachmentGeneration),
                }),
                "captured",
              ),
            Paused: (paused) =>
              stopped()
                .evolve({
                  reveal: Option.none(),
                  problem: Option.none(),
                  pause: Option.some(paused.pause),
                  attachment: Option.some(paused.pause.attachmentGeneration),
                  stage: "capturing",
                })
                .run(CaptureReveal.make()),
          }),
        ChangedPauseOnDefects: (change) => $.evolve(State.rebuilt({ ...context, pauseOnDefects: change.enabled })),
        CapturedReveal: (captured) =>
          settled(
            $.evolve({
              ...State.rebuilt({ ...context, reveal: Option.some(captured.reveal) }),
              pause: Option.some(captured.pause),
              attachment: Option.some(captured.pause.attachmentGeneration),
            }),
            "captured",
          ),
        FailedCapture: (failed) => settled($.evolve({ problem: Option.some(failed.problem) }), "unavailable"),
        PressedPauseOnDefects: () =>
          Match.value(model.stage).pipe(
            Match.whenOr("idle", "interrupting", () => $.set(model)),
            Match.whenOr("captured", "unavailable", () => turnedOver($.set(model), model.stage)),
            Match.whenOr("capturing", "toggling", "expanding", () =>
              $.evolve({ toggleRequested: !model.toggleRequested }),
            ),
            Match.exhaustive,
          ),
        CompletedSetPauseOnDefects: () => settled($.set(model), "captured"),
        FailedSetPauseOnDefects: (failed) =>
          $.evolve({
            problem: Option.some(failed.problem),
            toggleRequested: false,
            stage: Option.isSome(model.reveal) || Option.isNone(model.pause) ? "captured" : "unavailable",
          }),
        LoadedNode: (loaded) =>
          settled($.evolve({ tree: DebugTree.withLoaded(model.tree, loaded.key, loaded.nodes) }), "captured"),
        FailedLoadNode: (failed) => settled($.evolve({ problem: Option.some(failed.problem) }), "captured"),
        MovedCursor: (move) => $.evolve(Panel.cursorMoved(context, move.by)),
        PressedToggle: () => {
          if (model.stage === "captured" && State.onPauseOnDefectsRow(model.tree)) {
            return turnedOver($.set(model), model.stage)
          }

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

      const check = checkOf(next.model)

      return Equal.equals(check, checkOf(model))
        ? next
        : next.send(DebugSession, DebugSessionMessage.ChangedDefectCheck({ check }))
    },
    view: (h, model) =>
      debugPane({
        h,
        reads: h.reads,
        title: surfaces.breakpoints.title,
        text: breakpointsText,
        focus: h.props.focus,
        pane: breakpointsPane({ context: { ...model, facts: h.reads.session.facts }, value: model.stage }),
        note: Option.none(),
      }),
  })
  .pipe(
    Component.provide([captureRevealLayer, setPauseOnDefectsLayer, PanelEffects.loadNodeLayer, requestCommandLayer]),
  )
