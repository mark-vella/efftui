import * as Cause from "effect/Cause"
import type * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as Command from "effect/ui/Command"
import * as Component from "effect/ui/Component"
import * as Subscription from "effect/ui/Subscription"
import * as UiSchema from "effect/ui/UiSchema"

import * as OpenTui from "@effect/ui-opentui/OpenTui"
import { onCommands } from "@efftui/keymap/KeyCommands.ts"
import { CommandMap } from "@efftui/keymap/keybind.ts"
import * as Shared from "@efftui/ui/shared.ts"
import { textLine } from "@efftui/ui/text.ts"

import { CommandRequest, CommandRequests } from "./CommandRequests.ts"
import { RequestCommand, requestCommandLayer } from "./RequestCommand.ts"
import { answer, Notice } from "./answer.ts"

const noticeLifetime = Duration.seconds(5)

type Message = typeof NoticeLineMessage.Type

export const NoticeLineMessage = UiSchema.TaggedEnum({
  PressedExport: {},
  ReceivedRequest: { request: CommandRequest },
  CompletedAnswerRequest: { notice: Notice.pipe(Schema.Option) },
  ExpiredNotice: {},
})

/** `running` counts the requests that are being answered or wait for their turn. */
export const NoticeLineModel = Schema.Struct({ notice: Notice.pipe(Schema.Option), running: Schema.Int })

class AnswerRequest extends Command.Service<AnswerRequest>()("commands/AnswerRequest", {
  args: { request: CommandRequest },
  success: NoticeLineMessage,
  mode: "queue",
}) {}

const answerRequestLayer = AnswerRequest.toLayer(
  Effect.context<Effect.Services<ReturnType<typeof answer>>>().pipe(
    Effect.map(
      (services: Context.Context<Effect.Services<ReturnType<typeof answer>>>) => (args) =>
        answer(args.request).pipe(
          Effect.catchCauseIf(Cause.hasInterruptsOnly, () => Effect.succeedNone),
          Effect.map((maybeNotice) => NoticeLineMessage.CompletedAnswerRequest({ notice: maybeNotice })),
          Effect.provideContext(services),
        ),
    ),
  ),
)

const ExpireNotice = Command.make("commands/ExpireNotice", { mode: "switch" }, () =>
  Effect.sleep(noticeLifetime).pipe(Effect.as(NoticeLineMessage.ExpiredNotice())),
)

const requests = Subscription.make(
  "CommandRequests.next",
  CommandRequests.pipe(
    Effect.map((queued) => Stream.fromEffectRepeat(queued.next)),
    Stream.unwrap,
    Stream.map((request) => NoticeLineMessage.ReceivedRequest({ request })),
  ),
)

/**
 * Answers the commands that act on a pane's selection, on the whole session or on the chosen theme, one at a time in
 * the order they reach `CommandRequests`, and draws one line with the outcome of the last one. The line goes five
 * seconds after the last command ended. A saved theme leaves the line as it was, though its five seconds start again.
 */
export const NoticeLine = OpenTui.component({
  name: "NoticeLine",
  model: NoticeLineModel,
  message: NoticeLineMessage,
  reads: { theme: Shared.Palette },
})
  .make({
    init: () => ({ notice: Option.none(), running: 0 }),
    subscriptions: () => [
      requests,
      onCommands<Message>({ [CommandMap.session_export]: NoticeLineMessage.PressedExport() }),
    ],
    update: ($, message) => {
      const { model } = $

      return NoticeLineMessage.match(message, {
        PressedExport: () => $.run(RequestCommand.make({ request: CommandRequest.cases.Export.make({}) })),
        ReceivedRequest: (received) =>
          $.evolve({ running: model.running + 1 }).run(
            Command.interrupt(ExpireNotice),
            AnswerRequest.make({ request: received.request }),
          ),
        CompletedAnswerRequest: (completed) => {
          const maybeNotice = Option.orElse(completed.notice, () => model.notice)
          const running = model.running - 1
          const answered = $.evolve({ notice: maybeNotice, running })

          return running === 0 && Option.isSome(maybeNotice) ? answered.run(ExpireNotice.make()) : answered
        },
        ExpiredNotice: () => $.evolve({ notice: Option.none() }),
      })
    },
    view: (h, model) => {
      const { theme } = h.reads

      return h.box.style({ flexShrink: 0 }).children(
        model.notice.pipe(
          Option.map((notice) =>
            h.box
              .style({ height: 1, flexShrink: 0, paddingLeft: 1, backgroundColor: theme.backgroundPanel })
              .children(textLine(h, { fg: notice.tone === "done" ? theme.success : theme.error }, notice.text)),
          ),
          Option.getOrNull,
        ),
      )
    },
  })
  .pipe(Component.provide([answerRequestLayer, requestCommandLayer]))
