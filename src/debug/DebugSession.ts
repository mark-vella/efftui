import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as Command from "effect/ui/Command"
import * as Component from "effect/ui/Component"
import * as Subscription from "effect/ui/Subscription"
import * as UiSchema from "effect/ui/UiSchema"

import type { CommandRequests } from "@efftui/commands/CommandRequests.ts"
import * as DebugAuthority from "@efftui/debugger/DebugAuthority.ts"
import { InspectorUrl } from "@efftui/debugger/InspectorClient.ts"
import { onCommands, readEnd } from "@efftui/keymap/KeyCommands.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"

import { AttachDraft } from "./atoms.ts"
import { DebugControl } from "./control.ts"
import { CurrentFiber, DefectCheck } from "./pause.ts"
import * as Problems from "./problem.ts"
import * as Session from "./session.ts"
import { sharedSession } from "./shared-session.ts"

type Message = typeof DebugSessionMessage.Type

export const DebugSessionMessage = UiSchema.TaggedEnum({
  ChangedAuthority: { update: DebugAuthority.DebuggerUpdate },
  PressedAttach: {},
  SubmittedAttach: {},
  PressedDetach: {},
  PressedPauseResume: {},
  PressedAgentControl: {},
  SucceededAttach: { lease: Session.LeaseReceipt.pipe(Schema.Option) },
  SucceededControl: {},
  SucceededSetAgentControl: { enabled: Schema.Boolean },
  FailedCommand: { problem: Problems.Problem, remedy: Problems.Remedy },
  ChangedDefectCheck: { check: DefectCheck },
  ChangedCurrentFiber: { current: CurrentFiber },
})

export type DebugSessionModel = typeof DebugSessionModel.Type

export const DebugSessionModel = Schema.Struct({
  ...Session.SessionState.fields,
  check: DefectCheck,
  current: CurrentFiber,
})

/** Attaches to the program at `url`. A second one takes the place of the first. */
class Attach extends Command.Service<Attach>()("debug/Attach", {
  args: { url: Schema.String },
  success: DebugSessionMessage,
  mode: "switch",
}) {}

const failedCommand = Problems.orProblem((failure) =>
  DebugSessionMessage.FailedCommand({ problem: failure.problem, remedy: failure.remedy }),
)

const attachLayer = Attach.toLayer(
  Effect.context<DebugControl | CommandRequests>().pipe(
    Effect.map(
      (services) => (args) =>
        Schema.decodeEffect(InspectorUrl)(args.url.trim()).pipe(
          Effect.flatMap((url) => DebugControl.use((control) => control.attach(url))),
          Problems.asDebugProblem,
          Effect.map((leased) =>
            DebugSessionMessage.SucceededAttach({
              lease: Option.map(leased.leaseGeneration, (leaseGeneration) => ({
                authorityId: leased.authorityId,
                leaseGeneration,
              })),
            }),
          ),
          failedCommand,
          Effect.tap(() => readEnd),
          Effect.provideContext(services),
        ),
    ),
  ),
)

const Control = Schema.TaggedUnion({
  Detach: {},
  Pause: { attachmentGeneration: DebugAuthority.AttachmentGeneration },
  Resume: { attachmentGeneration: DebugAuthority.AttachmentGeneration },
  SetAgentControl: { enabled: Schema.Boolean },
})

/** Sends the debugger the one command this TUI then waits for. */
class ControlDebugger extends Command.Service<ControlDebugger>()("debug/ControlDebugger", {
  args: { control: Control },
  success: DebugSessionMessage,
  mode: "switch",
}) {}

const controlDebuggerLayer = ControlDebugger.toLayer(
  Effect.gen(function* () {
    const control = yield* DebugControl
    const services = yield* Effect.context<CommandRequests>()
    const succeeded = DebugSessionMessage.SucceededControl()

    const answer = Control.match({
      Detach: () => control.detach.pipe(Problems.asDebugProblem, Effect.as(succeeded), failedCommand),
      Pause: (pause) =>
        control.pause(pause.attachmentGeneration).pipe(Problems.asDebugProblem, Effect.as(succeeded), failedCommand),
      Resume: (resume) =>
        control.resume(resume.attachmentGeneration).pipe(Problems.asDebugProblem, Effect.as(succeeded), failedCommand),
      SetAgentControl: (set) =>
        control
          .setAgentControl(set.enabled)
          .pipe(
            Problems.asDebugProblem,
            Effect.as(DebugSessionMessage.SucceededSetAgentControl({ enabled: set.enabled })),
            failedCommand,
          ),
    })

    return (args) =>
      answer(args.control).pipe(
        Effect.tap(() => readEnd),
        Effect.provideContext(services),
      )
  }),
)

export const debugSessionLayers = [attachLayer, controlDebuggerLayer] as const

const authorityChanges = Subscription.make(
  "DebugAuthority.changes",
  DebugAuthority.DebugAuthority.pipe(
    Effect.map((authority) =>
      Stream.map(authority.changes, (update) => DebugSessionMessage.ChangedAuthority({ update })),
    ),
    Stream.unwrap,
  ),
)

const initialModel: DebugSessionModel = {
  ...Session.initialSession,
  check: DefectCheck.cases.Checking.make({}),
  current: CurrentFiber.cases.Unread.make({}),
}

/**
 * The debug session of this TUI: what the debugger reports, the command this TUI waits for, and what the Breakpoints and
 * Fibers panes read of the pause. It shares the facts that every debug pane and the status line show.
 */
export const DebugSession = Component.define({
  name: "DebugSession",
  model: DebugSessionModel,
  message: DebugSessionMessage,
  reads: { draft: AttachDraft },
  shares: {
    value: (session) => sharedSession(session.model),
    receives: ["ChangedDefectCheck", "ChangedCurrentFiber"],
  },
}).make({
  init: () => initialModel,
  subscriptions: () => [
    authorityChanges,
    onCommands<Message>({
      [CommandMap.debug_attach]: DebugSessionMessage.PressedAttach(),
      [CommandMap.attach_submit]: DebugSessionMessage.SubmittedAttach(),
      [CommandMap.debug_detach]: DebugSessionMessage.PressedDetach(),
      [CommandMap.debug_pause_resume]: DebugSessionMessage.PressedPauseResume(),
      [CommandMap.debug_agent_control]: DebugSessionMessage.PressedAgentControl(),
    }),
  ],
  update: ($, message) => {
    const { model } = $
    const { attachmentGeneration, agentControl } = model.status

    const control = (phase: Session.SessionPhase, request: typeof Control.Type) =>
      $.evolve({ phase }).run(ControlDebugger.make({ control: request }))

    return DebugSessionMessage.match(message, {
      ChangedAuthority: (change) =>
        $.evolve({ status: change.update.status, ...Session.changedBy(change.update.change) }),
      PressedAttach: () => $.run(AttachDraft.set(model.url)),
      SubmittedAttach: () =>
        $.evolve({ phase: "attaching", url: $.reads.draft, problem: Option.none() }).run(
          Command.interrupt(ControlDebugger),
          Attach.make({ url: $.reads.draft }),
        ),
      PressedDetach: () =>
        Match.value(model.phase).pipe(
          Match.when("ready", () => control("detaching", Control.cases.Detach.make({}))),
          Match.when("attaching", () => $.evolve({ phase: "ready" }).run(Command.interrupt(Attach))),
          Match.orElse(() => model),
        ),
      PressedPauseResume: () =>
        model.phase === "ready"
          ? DebugAuthority.DebuggerState.match(model.status.state, {
              Detached: () => model,
              Attaching: () => model,
              Running: () => control("pausing", Control.cases.Pause.make({ attachmentGeneration })),
              Paused: () => control("resuming", Control.cases.Resume.make({ attachmentGeneration })),
            })
          : model,
      PressedAgentControl: () =>
        model.phase === "ready"
          ? control("settingAgentControl", Control.cases.SetAgentControl.make({ enabled: !agentControl }))
          : model,
      SucceededAttach: (attached) => $.evolve({ phase: "ready", ownLease: attached.lease }),
      SucceededControl: () => $.evolve({ phase: "ready" }),
      SucceededSetAgentControl: (set) =>
        $.evolve({
          phase: "ready",
          ownAgentControl: Option.some({ authorityId: model.status.authorityId, enabled: set.enabled }),
        }),
      FailedCommand: (failed) =>
        $.evolve({ phase: "ready", problem: Option.some(failed.problem), remedy: failed.remedy }),
      ChangedDefectCheck: (change) => $.evolve({ check: change.check }),
      ChangedCurrentFiber: (change) => $.evolve({ current: change.current }),
    })
  },
})
