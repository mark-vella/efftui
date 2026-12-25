import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { Editor } from "@efftui/editor/Editor.ts"
import { locationLabel } from "@efftui/editor/SourceLocation.ts"
import type { SourceLocation } from "@efftui/editor/SourceLocation.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { tuiConsumer } from "@efftui/session/consumer.ts"
import { Terminal } from "@efftui/terminal/Terminal.ts"
import { ThemeState } from "@efftui/theme/ThemeState.ts"
import type { ThemeId } from "@efftui/theme/catalog.ts"
import * as DisplayText from "@efftui/ui/display-text.ts"

import { CommandRequest } from "./CommandRequests.ts"
import type { Copyable } from "./selection.ts"

export type Notice = typeof Notice.Type

/** The outcome of a command, for the line that reports it. */
export const Notice = Schema.Struct({ text: DisplayText.DisplayText, tone: Schema.Literals(["done", "failed"]) })

const done = (text: string): Notice => ({ text: DisplayText.displayText(text), tone: "done" })

const failed = (text: string): Notice => ({ text: DisplayText.displayText(text), tone: "failed" })

const failedLogged = (text: string, error: Error) =>
  Effect.logWarning("Command failed", Cause.fail(error)).pipe(
    Effect.annotateLogs({ notice: text }),
    Effect.as(failed(text)),
  )

const copy = (copied: Copyable) =>
  Terminal.pipe(
    Effect.flatMap((terminal) => terminal.copy(copied.text)),
    Effect.as(done(`Copied ${copied.name}: ${copied.text}`)),
    Effect.catchTags({
      "Terminal.ClipboardUnavailable": (error) =>
        failedLogged(`Could not copy ${copied.name}; try again or use an OSC 52 terminal`, error),
    }),
  )

const reveal = (location: SourceLocation) =>
  Editor.pipe(
    Effect.flatMap((editor) => editor.open(location)),
    Effect.map((program) => done(`Opened ${locationLabel(location)} in ${program}`)),
    Effect.catchTags({
      "Editor.NoEditor": () => Effect.succeed(failed("No editor: set $VISUAL or $EDITOR before starting efftui")),
      "Editor.EditorFailed": (error) =>
        failedLogged(`Editor failed: ${error.reason}; check outside efftui: ${error.command}`, error),
    }),
  )

const exportSession = SessionWrites.pipe(
  Effect.flatMap((writes) => writes.exportSession(tuiConsumer)),
  Effect.map((exported) =>
    done(
      `Exported ${DisplayText.plural(exported.result.spans, "span")} and ${DisplayText.plural(exported.result.metrics, "metric")} to ${exported.result.file}`,
    ),
  ),
  Effect.catchTags({
    "Session.RequestFailed": (error) => failedLogged(error.message, error),
    "SessionExport.ExportFailed": (error) => failedLogged(`Could not export the session: ${error.reason}`, error),
  }),
)

const saveTheme = (theme: ThemeId) =>
  ThemeState.pipe(
    Effect.flatMap((state) => state.save(theme)),
    Effect.as(Option.none<Notice>()),
    Effect.catchTags({
      "ThemeState.ThemeNotSaved": (error) =>
        failedLogged(`Theme active; not saved: ${error.reason}`, error).pipe(Effect.asSome),
    }),
  )

/** Runs a command and says what to report. A theme that was saved needs no report. */
export const answer = CommandRequest.match({
  Copy: (request) =>
    request.selected.pipe(
      Option.flatMap((selected) => selected.copy),
      Option.match({
        onNone: () => Effect.succeed(failed("Nothing to copy here")),
        onSome: copy,
      }),
      Effect.asSome,
    ),
  Reveal: (request) =>
    Option.match(request.selected, {
      onNone: () => Effect.succeed(failed("Nothing selected to reveal")),
      onSome: (selected) =>
        Result.match(selected.location, {
          onFailure: (reason) => Effect.succeed(failed(reason)),
          onSuccess: reveal,
        }),
    }).pipe(Effect.asSome),
  Export: () => Effect.asSome(exportSession),
  SaveTheme: (request) => saveTheme(request.theme),
  Failed: (request) => Effect.succeedSome(failed(request.text)),
})
