import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as Command from "effect/ui/Command"
import * as Component from "effect/ui/Component"
import * as UiSchema from "effect/ui/UiSchema"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import { surfaces } from "@efftui/app/surfaces.ts"
import { CommandRequest } from "@efftui/commands/CommandRequests.ts"
import { RequestCommand, requestCommandLayer } from "@efftui/commands/RequestCommand.ts"
import { debugPane, DebugPaneProps, debugPaneReads, pausedTitle } from "@efftui/debug/debug-pane.ts"
import { Debuggee, DebuggeePause } from "@efftui/debug/debuggee.ts"
import * as PanelEffects from "@efftui/debug/panel-effects.ts"
import * as Panel from "@efftui/debug/panel.ts"
import * as DebugTree from "@efftui/debug/tree.ts"
import { onCommands } from "@efftui/keymap/KeyCommands.ts"

import { contextDetails, contextPane, contextText, noSourceLocation } from "./pane.ts"

type Message = typeof ContextMessage.Type

export const ContextMessage = UiSchema.TaggedEnum({
  ...Panel.panelMessages,
  CapturedContext: { pause: DebuggeePause, nodes: Schema.Array(DebugTree.TreeNode) },
})

/** Reads the services of the paused fiber. */
class CaptureContext extends Command.Service<CaptureContext>()("debug/CaptureContext", {
  success: ContextMessage,
  mode: "switch",
}) {}

const captureContextLayer = CaptureContext.toLayer(
  PanelEffects.capturing({
    read: (authority) => authority.context(Option.none()),
    onCaptured: (captured) =>
      ContextMessage.CapturedContext({
        pause: captured.pause,
        nodes: DebugTree.variableNodes(captured.value, "context"),
      }),
  }),
)

export const ContextPane = OpenTui.component({
  name: "ContextPane",
  props: DebugPaneProps,
  model: Panel.PanelModel,
  message: ContextMessage,
  reads: debugPaneReads,
})
  .make({
    init: () => Panel.startingPanel,
    subscriptions: (pane) => [
      PanelEffects.debuggeeChanges,
      onCommands<Message>(pane.props.active ? PanelEffects.panelCommands : {}),
    ],
    update: ($, message) => {
      const { model } = $
      const context = { ...model, facts: $.reads.session.facts }
      const shown = { context, value: model.stage, detailsOf: contextDetails }

      const maybeRow = Panel.selectedRow({ tree: model.tree, locate: () => Result.fail(noSourceLocation) })

      const request = (requested: CommandRequest) => $.run(RequestCommand.make({ request: requested }))

      const unpaused = () =>
        $.evolve(Panel.unpausedPanel).run(Command.interrupt(CaptureContext), Command.interrupt(PanelEffects.LoadNode))

      return ContextMessage.match(message, {
        ChangedDebuggee: (change) =>
          Debuggee.match(change.debuggee, {
            Detached: unpaused,
            Running: unpaused,
            Paused: (paused) =>
              $.evolve(Panel.pausedPanel(paused.pause)).run(
                Command.interrupt(PanelEffects.LoadNode),
                CaptureContext.make(),
              ),
          }),
        CapturedContext: (captured) =>
          $.evolve({
            ...Panel.withTree(context, DebugTree.treeOf(captured.nodes)),
            pause: Option.some(captured.pause),
            stage: "captured",
          }),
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
    },
    view: (h, model) => {
      const { facts } = h.reads.session

      return debugPane({
        h,
        reads: h.reads,
        title: pausedTitle(surfaces.context.title, facts.notice),
        text: contextText,
        focus: h.props.focus,
        pane: contextPane({ context: { ...model, facts }, value: model.stage }),
        note: Option.none(),
      })
    },
  })
  .pipe(Component.provide([captureContextLayer, PanelEffects.loadNodeLayer, requestCommandLayer]))
