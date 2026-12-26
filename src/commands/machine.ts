import * as Cause from "effect/Cause"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as Match from "effect/Match"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import type { EventFromLogic } from "xstate"

import { Editor } from "@efftui/editor/Editor.ts"
import { locationLabel, SourceLocation } from "@efftui/editor/SourceLocation.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { Terminal } from "@efftui/terminal/Terminal.ts"
import { ThemeState } from "@efftui/theme/ThemeState.ts"
import { ThemeId } from "@efftui/theme/catalog.ts"
import { DisplayText, displayText, plural } from "@efftui/ui/display-text.ts"
import { createEffectLogic, setupEffect } from "@xstate/effect"

import { CommandRequest, CommandRequests } from "./CommandRequests.ts"
import type { Selected } from "./selection.ts"
import { Copyable } from "./selection.ts"

const noticeLifetime = Duration.seconds(5)

export const Notice = Schema.Struct({ text: DisplayText, tone: Schema.Literals(["done", "failed"]) })

export type Notice = typeof Notice.Type

const done = (text: string): Notice => ({ text: displayText(text), tone: "done" })

const failed = (text: string): Notice => ({ text: displayText(text), tone: "failed" })

const failedLogged = (text: string, error: Error) =>
  Effect.logWarning(text, Cause.fail(error)).pipe(Effect.as(failed(text)))

const nextRequest = createEffectLogic(CommandRequests.use((requests) => requests.next))

const copyValue = createEffectLogic({
  schemas: { input: Copyable },
  effect: ({ input }) =>
    Terminal.use((terminal) => terminal.copy(input.text)).pipe(
      Effect.as(done(`Copied ${input.name}: ${input.text}`)),
      Effect.catchTag("Terminal.ClipboardUnavailable", (error) =>
        failedLogged(`Could not copy ${input.name}; try again or use an OSC 52 terminal`, error),
      ),
    ),
})

const openLocation = createEffectLogic({
  schemas: { input: SourceLocation },
  effect: ({ input }) =>
    Editor.use((editor) => editor.open(input)).pipe(
      Effect.map((program) => done(`Opened ${locationLabel(input)} in ${program}`)),
      Effect.catchTags({
        "Editor.NoEditor": () => Effect.succeed(failed(`No editor: set $VISUAL or $EDITOR before starting efftui`)),
        "Editor.EditorFailed": (error) =>
          failedLogged(`Editor failed: ${error.reason}; check outside efftui: ${error.command}`, error),
      }),
    ),
})

const exportSession = createEffectLogic(
  SessionWrites.use((writes) => writes.exportSession(tuiConsumer)).pipe(
    Effect.map(({ result: { file, spans, metrics } }) =>
      done(`Exported ${plural(spans, "span")} and ${plural(metrics, "metric")} to ${file}`),
    ),
    Effect.catchTags({
      "Session.RequestFailed": (error) => failedLogged(error.message, error),
      "SessionExport.ExportFailed": (error) => failedLogged(`Could not export the session: ${error.reason}`, error),
    }),
  ),
)

const saveTheme = createEffectLogic({
  schemas: { input: ThemeId },
  effect: ({ input }) =>
    ThemeState.use((state) => state.save(input)).pipe(
      Effect.as(Option.none<Notice>()),
      Effect.catchTag("ThemeState.ThemeNotSaved", (error) =>
        failedLogged(`Theme active; not saved: ${error.reason}`, error).pipe(Effect.asSome),
      ),
    ),
})

const noticeExpiry = createEffectLogic(Effect.sleep(noticeLifetime))

const showing = (notice: Notice) => ({
  target: ".showing" as const,
  reenter: true,
  context: { notice: Option.some(notice) },
})

const showingNotice = (notice: Notice) => ({
  target: "ready.showing" as const,
  context: { notice: Option.some(notice) },
})

const shown = ({ event }: { readonly event: { readonly output: Notice } }) => showingNotice(event.output)

const saved = ({
  context,
  event,
}: {
  readonly context: { readonly notice: Option.Option<Notice> }
  readonly event: { readonly output: Option.Option<Notice> }
}) =>
  event.output.pipe(
    Option.orElse(() => context.notice),
    Option.match({
      onNone: () => ({ target: "ready.quiet" as const }),
      onSome: showingNotice,
    }),
  )

const copyOf = (selected: Option.Option<Selected>) =>
  selected.pipe(
    Option.flatMap(({ copy }) => copy),
    Option.match({
      onNone: () => showing(failed("Nothing to copy here")),
      onSome: (input) => ({ target: "copying" as const, input }),
    }),
  )

const revealOf = (selected: Option.Option<Selected>) =>
  Option.match(selected, {
    onNone: () => showing(failed("Nothing selected to reveal")),
    onSome: ({ location }) =>
      Result.match(location, {
        onFailure: (reason) => showing(failed(reason)),
        onSuccess: (input) => ({ target: "revealing" as const, input }),
      }),
  })

const answer = (request: CommandRequest) =>
  Match.valueTags(request, {
    Copy: ({ selected }) => copyOf(selected),
    Reveal: ({ selected }) => revealOf(selected),
    Export: () => ({ target: "exporting" as const }),
    SaveTheme: ({ theme }) => ({ target: "saving" as const, input: theme }),
    Failed: ({ text }) => showing(failed(text)),
  })

const NoPayload = Schema.Struct({})

/**
 * Runs the commands that act on a pane's selection, on the whole session or on the chosen theme, one at a time in the
 * order they reach `CommandRequests`, and owns the notice that reports each outcome for five seconds, or until the next
 * one replaces it. A saved theme leaves the notice line as it was, though a notice on show starts its five seconds
 * again. Every command arrives through `CommandRequests`: copy and reveal from the pane that owns the selection, saving
 * a theme from the theme machine, and export from this machine's own `SESSION.EXPORT`.
 */
export const commandsMachine = setupEffect({
  schemas: {
    context: Schema.Struct({ notice: Schema.Option(Notice) }),
    events: { "SESSION.EXPORT": NoPayload },
  },
  actions: {
    requestExport: (_args) => CommandRequests.use((requests) => requests.request(CommandRequest.cases.Export.make({}))),
  },
  actors: { nextRequest, copyValue, openLocation, exportSession, saveTheme, noticeExpiry },
  states: {
    ready: { states: { quiet: {}, showing: {} } },
    copying: { schemas: { input: Copyable } },
    revealing: { schemas: { input: SourceLocation } },
    exporting: {},
    saving: { schemas: { input: ThemeId } },
  },
}).createMachine({
  id: "commands",
  context: { notice: Option.none() },
  on: { "SESSION.EXPORT": (args, enq) => enq(args.actions.requestExport, args) },
  initial: "ready",
  states: {
    ready: {
      invoke: { src: "nextRequest", onDone: ({ event }) => answer(event.output) },
      initial: "quiet",
      states: {
        quiet: {},
        showing: {
          invoke: { src: "noticeExpiry", onDone: { target: "quiet", context: { notice: Option.none() } } },
        },
      },
    },
    copying: {
      invoke: { src: "copyValue", input: ({ input }) => input, onDone: shown },
    },
    revealing: {
      invoke: { src: "openLocation", input: ({ input }) => input, onDone: shown },
    },
    exporting: {
      invoke: { src: "exportSession", onDone: shown },
    },
    saving: {
      invoke: { src: "saveTheme", input: ({ input }) => input, onDone: saved },
    },
  },
})

export type CommandsEvent = EventFromLogic<typeof commandsMachine>
