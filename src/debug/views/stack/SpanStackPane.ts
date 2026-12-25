import * as Array from "effect/Array"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Command from "effect/ui/Command"
import * as Component from "effect/ui/Component"
import * as UiSchema from "effect/ui/UiSchema"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import { surfaces } from "@efftui/app/surfaces.ts"
import { CommandRequest } from "@efftui/commands/CommandRequests.ts"
import { RequestCommand, requestCommandLayer } from "@efftui/commands/RequestCommand.ts"
import { AppConfig } from "@efftui/config/AppConfig.ts"
import { debugPane, DebugPaneProps, debugPaneReads, pausedTitle } from "@efftui/debug/debug-pane.ts"
import { Debuggee, DebuggeePause } from "@efftui/debug/debuggee.ts"
import * as PanelEffects from "@efftui/debug/panel-effects.ts"
import * as Panel from "@efftui/debug/panel.ts"
import * as DebugTree from "@efftui/debug/tree.ts"
import { onCommands } from "@efftui/keymap/KeyCommands.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"

import { spanStackDetails, spanStackPane, spanStackText } from "./pane.ts"
import * as State from "./state.ts"

type Message = typeof SpanStackMessage.Type

export const SpanStackMessage = UiSchema.TaggedEnum({
  ...Panel.panelMessages,
  CapturedSpans: {
    pause: DebuggeePause,
    frames: Schema.Array(DebugTree.TreeNode),
    ignoreList: Schema.Array(Schema.String),
  },
  PressedIgnoreList: {},
})

export type SpanStackModel = typeof SpanStackModel.Type

export const SpanStackModel = Schema.Struct({
  ...Panel.PanelModel.fields,
  frames: Schema.Array(DebugTree.TreeNode),
  ignoreList: Schema.Array(Schema.String),
  ignoreListEnabled: Schema.Boolean,
})

/** Reads the spans the paused fiber is in, and the ignore list of the config. */
class CaptureSpanStack extends Command.Service<CaptureSpanStack>()("debug/CaptureSpanStack", {
  success: SpanStackMessage,
  mode: "switch",
}) {}

const captureSpanStackLayer = CaptureSpanStack.toLayer(
  AppConfig.pipe(
    Effect.flatMap((config) =>
      PanelEffects.capturing({
        read: (authority) => authority.spanStack(Option.none()),
        onCaptured: (captured) =>
          SpanStackMessage.CapturedSpans({
            pause: captured.pause,
            frames: captured.value.map(State.spanNode),
            ignoreList: config.settings.debug.spanStackIgnoreList,
          }),
      }),
    ),
  ),
)

const ignoreListNote = (model: SpanStackModel) =>
  Array.match(model.ignoreList, {
    onEmpty: () => "No ignore list: set debug.spanStackIgnoreList in config.json.",
    onNonEmpty: (patterns) => `Ignore list ${model.ignoreListEnabled ? "on" : "off"}: ${Array.join(patterns, ", ")}`,
  })

export const SpanStackPane = OpenTui.component({
  name: "SpanStackPane",
  props: DebugPaneProps,
  model: SpanStackModel,
  message: SpanStackMessage,
  reads: debugPaneReads,
})
  .make({
    init: () => ({ ...Panel.startingPanel, frames: [], ignoreList: [], ignoreListEnabled: true }),
    subscriptions: (pane) => [
      PanelEffects.debuggeeChanges,
      onCommands<Message>(
        pane.props.active
          ? {
              ...PanelEffects.panelCommands,
              [CommandMap.span_stack_ignore_list]: SpanStackMessage.PressedIgnoreList(),
            }
          : {},
      ),
    ],
    update: ($, message) => {
      const { model } = $
      const context = { ...model, facts: $.reads.session.facts }
      const shown = { context, value: model.stage, detailsOf: spanStackDetails }

      const maybeRow = Panel.selectedRow({ tree: model.tree, locate: State.locateSpan })

      const request = (requested: CommandRequest) => $.run(RequestCommand.make({ request: requested }))

      const unpaused = () =>
        $.evolve({ ...Panel.unpausedPanel, frames: [] }).run(
          Command.interrupt(CaptureSpanStack),
          Command.interrupt(PanelEffects.LoadNode),
        )

      return SpanStackMessage.match(message, {
        ChangedDebuggee: (change) =>
          Debuggee.match(change.debuggee, {
            Detached: unpaused,
            Running: unpaused,
            Paused: (paused) =>
              $.evolve({ ...Panel.pausedPanel(paused.pause), frames: [] }).run(
                Command.interrupt(PanelEffects.LoadNode),
                CaptureSpanStack.make(),
              ),
          }),
        CapturedSpans: (captured) =>
          $.evolve({
            ...Panel.withTree(
              context,
              DebugTree.treeOf(State.visibleSpans(captured.frames, captured.ignoreList, model.ignoreListEnabled)),
            ),
            pause: Option.some(captured.pause),
            frames: captured.frames,
            ignoreList: captured.ignoreList,
            stage: "captured",
          }),
        PressedIgnoreList: () => $.evolve(State.ignoreListToggled(context)),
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
      const pane = spanStackPane({ context: { ...model, facts }, value: model.stage })

      return debugPane({
        h,
        reads: h.reads,
        title: pausedTitle(surfaces["span-stack"].title, facts.notice),
        text: spanStackText,
        focus: h.props.focus,
        pane,
        note: pane.phase === "captured" ? Option.some(ignoreListNote(model)) : Option.none(),
      })
    },
  })
  .pipe(Component.provide([captureSpanStackLayer, PanelEffects.loadNodeLayer, requestCommandLayer]))
