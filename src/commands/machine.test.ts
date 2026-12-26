import { describe, expect, expectTypeOf } from "bun:test"
import * as Array from "effect/Array"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Result from "effect/Result"
import * as String from "effect/String"
import * as TestClock from "effect/testing/TestClock"

import { Editor } from "@efftui/editor/Editor.ts"
import type { SourceLocation } from "@efftui/editor/SourceLocation.ts"
import { EditorFailed, NoEditor } from "@efftui/editor/error.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { SessionExportFailed } from "@efftui/session/error.ts"
import { SessionRevision } from "@efftui/session/writes.ts"
import { Terminal, terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import { ClipboardUnavailable } from "@efftui/terminal/error.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { withLogLines } from "@efftui/testing/log-lines.ts"
import { ThemeState } from "@efftui/theme/ThemeState.ts"
import type { ThemeId } from "@efftui/theme/catalog.ts"
import { ThemeNotSaved } from "@efftui/theme/error.ts"
import { displayText } from "@efftui/ui/display-text.ts"
import { createEffectActor, send, waitFor } from "@xstate/effect"
import type { EffectActor } from "@xstate/effect"

import { CommandRequest, CommandRequests, commandRequestsLayer } from "./CommandRequests.ts"
import { commandsMachine } from "./machine.ts"
import type { CommandsEvent, Notice } from "./machine.ts"
import type { Selected } from "./selection.ts"

type CommandsActor = EffectActor<typeof commandsMachine>

/** The actor as a sender of events it does not declare. */
type AnyEventSender = { send(event: { readonly type: string }): void }

const location = { path: "/srv/app/src/main.ts", line: 12, column: 3 }

const editorOpening = (program: string, opened = Ref.makeUnsafe<ReadonlyArray<SourceLocation>>([])) =>
  Layer.succeed(
    Editor,
    Editor.of({
      open: Effect.fn("Editor.open")((at: SourceLocation) =>
        Ref.update(opened, Array.append(at)).pipe(Effect.as(program)),
      ),
    }),
  )

const exportedTo = (file: string, { spans, metrics } = { spans: 6, metrics: 2 }) =>
  Layer.mock(SessionWrites)({
    exportSession: () => Effect.succeed({ result: { file, spans, metrics }, revision: SessionRevision.make(1) }),
  })

const themeSaving = (save: ThemeState["Service"]["save"]) =>
  Layer.succeed(ThemeState, ThemeState.of({ initial: "tokyo-night", save }))

type Services = {
  readonly terminal?: Layer.Layer<Terminal>
  readonly editor?: Layer.Layer<Editor>
  readonly session?: Layer.Layer<SessionWrites>
  readonly theme?: Layer.Layer<ThemeState>
}

const it = testEffect(Layer.mergeAll(commandRequestsLayer, Logger.layer([])))

const withServices = ({
  terminal = terminalRecordingLayer(Ref.makeUnsafe<ReadonlyArray<string>>([])),
  editor = editorOpening("code"),
  session = exportedTo("/state/exports/now.json"),
  theme = themeSaving(() => Effect.void),
}: Services = {}) => Effect.provide(Layer.mergeAll(terminal, editor, session, theme))

const noticeAfter = Effect.fnUntraced(function* (
  actor: CommandsActor,
  command: Effect.Effect<void, never, CommandRequests>,
) {
  const before = actor.getSnapshot().context.notice

  yield* command

  const shown = yield* waitFor(
    actor,
    (snapshot) => snapshot.context.notice !== before && Option.isSome(snapshot.context.notice),
  )

  return Option.getOrUndefined(shown.context.notice)
})

const selected = (copy: Selected["copy"], at: Selected["location"] = Result.fail("no location")) =>
  Option.some({ copy, location: at })

const requested = (request: CommandRequest) => CommandRequests.use((requests) => requests.request(request))

const copying = (copy: Selected["copy"]) => requested(CommandRequest.cases.Copy.make({ selected: selected(copy) }))

const revealing = (at: Selected["location"]) =>
  requested(CommandRequest.cases.Reveal.make({ selected: selected(Option.none(), at) }))

const copyingNothingSelected = requested(CommandRequest.cases.Copy.make({ selected: Option.none() }))

const revealingNothingSelected = requested(CommandRequest.cases.Reveal.make({ selected: Option.none() }))

const savingTheme = (theme: ThemeId) => requested(CommandRequest.cases.SaveTheme.make({ theme }))

/** Completes `waiting` when the machine asks for its next command, just before the wait for one starts. */
const requestsSignalling = (waiting: Deferred.Deferred<void>) =>
  Layer.effect(
    CommandRequests,
    CommandRequests.useSync((requests) =>
      CommandRequests.of({
        ...requests,
        next: Deferred.succeed(waiting, undefined).pipe(Effect.andThen(requests.next)),
      }),
    ),
  )

const exportNoticeShown = (snapshot: ReturnType<CommandsActor["getSnapshot"]>) =>
  Option.exists(snapshot.context.notice, ({ text }) => String.startsWith("Exported")(text))

const savedAndReady =
  (saved: Ref.Ref<ReadonlyArray<ThemeId>>) => (snapshot: ReturnType<CommandsActor["getSnapshot"]>) =>
    snapshot.matches("ready") && saved.pipe(Ref.getUnsafe, Array.isReadonlyArrayNonEmpty)

const done = (text: string): Notice => ({ text: displayText(text), tone: "done" })

const failed = (text: string): Notice => ({ text: displayText(text), tone: "failed" })

describe("commandsMachine", () => {
  it.effect("copy puts the selected text on the clipboard and says what it copied", () => {
    const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])

    return Effect.gen(function* () {
      const actor = yield* createEffectActor(commandsMachine)
      const notice = yield* noticeAfter(actor, copying(Option.some({ name: "http.route", text: "/orders\n?page=2" })))

      expect(Ref.getUnsafe(copies)).toEqual(["/orders\n?page=2"])
      expect(notice).toEqual(done("Copied http.route: /orders ?page=2"))
    }).pipe(withServices({ terminal: terminalRecordingLayer(copies) }))
  })

  it.effect(
    "copy is not an event of the commands machine: a copy sent to it is ignored, as it comes only from CommandRequests",
    () => {
      const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])

      return Effect.gen(function* () {
        const actor = yield* createEffectActor(commandsMachine)
        const sender: AnyEventSender = actor

        const copyEvent = {
          type: "VALUE.COPY",
          selected: selected(Option.some({ name: "sent", text: "sent" })),
        } as const

        expectTypeOf(copyEvent).not.toExtend<CommandsEvent>()
        sender.send(copyEvent)

        const notice = yield* noticeAfter(actor, send(actor, { type: "SESSION.EXPORT" }))

        expect(Ref.getUnsafe(copies)).toEqual([])
        expect(notice).toEqual(done("Exported 6 spans and 2 metrics to /state/exports/now.json"))
      }).pipe(withServices({ terminal: terminalRecordingLayer(copies) }))
    },
  )

  it.effect("a clipboard send failure gets a cause-neutral notice with recovery", () =>
    Effect.gen(function* () {
      const { result: notice, lines } = yield* withLogLines(
        Effect.gen(function* () {
          const actor = yield* createEffectActor(commandsMachine)

          return yield* noticeAfter(actor, copying(Option.some({ name: "http.route", text: "/orders" })))
        }),
      )

      expect(notice).toEqual(failed("Could not copy http.route; try again or use an OSC 52 terminal"))
      expect(lines).toEqual([
        expect.stringMatching(
          /^level=WARN message="Could not copy http\.route; try again or use an OSC 52 terminal" cause="Terminal\.ClipboardUnavailable: Clipboard unavailable/,
        ),
      ])
    }).pipe(
      withServices({
        terminal: Layer.succeed(
          Terminal,
          Terminal.of({
            copy: Effect.fn("Terminal.copy")(() => ClipboardUnavailable.make({}).pipe(Effect.fail)),
            handOver: Effect.fn("Terminal.handOver")((effect) => effect),
          }),
        ),
      }),
    ),
  )

  it.effect("copy with nothing selected, or on a row with nothing to copy, copies nothing and says so", () => {
    const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])

    return Effect.gen(function* () {
      const actor = yield* createEffectActor(commandsMachine)
      const nothingSelected = yield* noticeAfter(actor, copyingNothingSelected)
      const nothingToCopy = yield* noticeAfter(actor, copying(Option.none()))

      expect(Ref.getUnsafe(copies)).toEqual([])
      expect([nothingSelected, nothingToCopy]).toEqual([failed("Nothing to copy here"), failed("Nothing to copy here")])
    }).pipe(withServices({ terminal: terminalRecordingLayer(copies) }))
  })

  it.effect("reveal on a selection without a location shows the pane's reason and opens nothing", () => {
    const opened = Ref.makeUnsafe<ReadonlyArray<SourceLocation>>([])

    return Effect.gen(function* () {
      const actor = yield* createEffectActor(commandsMachine)
      const notice = yield* noticeAfter(actor, revealing(Result.fail("request has no source location")))

      expect(Ref.getUnsafe(opened)).toEqual([])
      expect(notice).toEqual(failed("request has no source location"))
    }).pipe(withServices({ editor: editorOpening("code", opened) }))
  })

  it.effect("reveal with nothing selected says so and opens nothing", () => {
    const opened = Ref.makeUnsafe<ReadonlyArray<SourceLocation>>([])

    return Effect.gen(function* () {
      const actor = yield* createEffectActor(commandsMachine)
      const notice = yield* noticeAfter(actor, revealingNothingSelected)

      expect(Ref.getUnsafe(opened)).toEqual([])
      expect(notice).toEqual(failed("Nothing selected to reveal"))
    }).pipe(withServices({ editor: editorOpening("code", opened) }))
  })

  it.effect("reveal opens the selection's location in the editor and says where and with what", () => {
    const opened = Ref.makeUnsafe<ReadonlyArray<SourceLocation>>([])

    return Effect.gen(function* () {
      const actor = yield* createEffectActor(commandsMachine)
      const notice = yield* noticeAfter(actor, revealing(Result.succeed(location)))

      expect(Ref.getUnsafe(opened)).toEqual([location])
      expect(notice).toEqual(done("Opened /srv/app/src/main.ts:12:3 in nvim"))
    }).pipe(withServices({ editor: editorOpening("nvim", opened) }))
  })

  for (const [reason, error, text] of [
    ["no editor is set", NoEditor.make({}), "No editor: set $VISUAL or $EDITOR before starting efftui"],
    [
      "the editor exits unsuccessfully",
      EditorFailed.make({ command: "vim +12 /srv/app/src/main.ts", reason: "exited with code 1", cause: 1 }),
      "Editor failed: exited with code 1; check outside efftui: vim +12 /srv/app/src/main.ts",
    ],
  ] as const) {
    it.effect(`reveal when ${reason} says why nothing opened`, () =>
      Effect.gen(function* () {
        const actor = yield* createEffectActor(commandsMachine)
        const notice = yield* noticeAfter(actor, revealing(Result.succeed(location)))

        expect(notice).toEqual(failed(text))
      }).pipe(
        withServices({
          editor: Layer.succeed(Editor, Editor.of({ open: Effect.fn("Editor.open")(() => Effect.fail(error)) })),
        }),
      ),
    )
  }

  it.effect("export names the file it wrote and how many spans and metrics it holds", () =>
    Effect.gen(function* () {
      const actor = yield* createEffectActor(commandsMachine)
      const notice = yield* noticeAfter(actor, send(actor, { type: "SESSION.EXPORT" }))

      expect(notice).toEqual(done("Exported 6 spans and 2 metrics to /state/exports/now.json"))
    }).pipe(withServices()),
  )

  it.effect("export of one span and one metric names each in the singular", () =>
    Effect.gen(function* () {
      const actor = yield* createEffectActor(commandsMachine)
      const notice = yield* noticeAfter(actor, send(actor, { type: "SESSION.EXPORT" }))

      expect(notice).toEqual(done("Exported 1 span and 1 metric to /state/exports/now.json"))
    }).pipe(withServices({ session: exportedTo("/state/exports/now.json", { spans: 1, metrics: 1 }) })),
  )

  it.live(
    "while the machine waits for a command, an export sent in the same instant a copy is queued runs after the copy, and neither is lost",
    () => {
      const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
      const waiting = Deferred.makeUnsafe<void>()

      return Effect.gen(function* () {
        const actor = yield* createEffectActor(commandsMachine)

        yield* Deferred.await(waiting)
        yield* copying(Option.some({ name: "http.route", text: "/orders" }))
        yield* send(actor, { type: "SESSION.EXPORT" })

        const exported = yield* waitFor(actor, exportNoticeShown)

        expect({ copies: Ref.getUnsafe(copies), notice: Option.getOrUndefined(exported.context.notice) }).toEqual({
          copies: ["/orders"],
          notice: done("Exported 6 spans and 2 metrics to /state/exports/now.json"),
        })
      }).pipe(withServices({ terminal: terminalRecordingLayer(copies) }), Effect.provide(requestsSignalling(waiting)))
    },
  )

  it.live("export sent while a copy runs waits for the copy, then runs", () => {
    const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
    const copyStarted = Deferred.makeUnsafe<void>()
    const copyMayFinish = Deferred.makeUnsafe<void>()

    const slowCopy = Layer.succeed(
      Terminal,
      Terminal.of({
        copy: Effect.fn("Terminal.copy")((text: string) =>
          Deferred.succeed(copyStarted, undefined).pipe(
            Effect.andThen(Deferred.await(copyMayFinish)),
            Effect.andThen(Ref.update(copies, Array.append(text))),
          ),
        ),
        handOver: Effect.fn("Terminal.handOver")((effect) => effect),
      }),
    )

    return Effect.gen(function* () {
      const actor = yield* createEffectActor(commandsMachine)

      yield* copying(Option.some({ name: "http.route", text: "/orders" }))
      yield* Deferred.await(copyStarted)
      yield* waitFor(actor, (snapshot) => snapshot.matches("copying"))
      yield* send(actor, { type: "SESSION.EXPORT" })
      yield* Deferred.succeed(copyMayFinish, undefined)

      const exported = yield* waitFor(actor, exportNoticeShown)

      expect({ copies: Ref.getUnsafe(copies), notice: Option.getOrUndefined(exported.context.notice) }).toEqual({
        copies: ["/orders"],
        notice: done("Exported 6 spans and 2 metrics to /state/exports/now.json"),
      })
    }).pipe(withServices({ terminal: slowCopy }))
  })

  it.effect("a failed export says why", () =>
    Effect.gen(function* () {
      const actor = yield* createEffectActor(commandsMachine)
      const notice = yield* noticeAfter(actor, send(actor, { type: "SESSION.EXPORT" }))

      expect(notice).toEqual(failed("Could not export the session: EACCES: permission denied"))
    }).pipe(
      withServices({
        session: Layer.mock(SessionWrites)({
          exportSession: () =>
            Effect.fail(
              SessionExportFailed.make({ kind: "WriteFailed", reason: "EACCES: permission denied", cause: "EACCES" }),
            ),
        }),
      }),
    ),
  )

  it.effect(
    "saving a theme writes it and leaves the notice on show as it was, still going away in five seconds",
    () => {
      const saved = Ref.makeUnsafe<ReadonlyArray<ThemeId>>([])

      return Effect.gen(function* () {
        const actor = yield* createEffectActor(commandsMachine)

        yield* noticeAfter(actor, copyingNothingSelected)
        yield* savingTheme("nord")

        const afterSaving = yield* waitFor(actor, savedAndReady(saved))

        yield* TestClock.adjust("5 seconds")

        const expired = yield* waitFor(actor, (snapshot) => Option.isNone(snapshot.context.notice))

        expect(Ref.getUnsafe(saved)).toEqual(["nord"])
        expect([afterSaving.context.notice, expired.context.notice]).toEqual([
          Option.some(failed("Nothing to copy here")),
          Option.none(),
        ])
      }).pipe(withServices({ theme: themeSaving((theme) => Ref.update(saved, Array.append(theme))) }))
    },
  )

  it.effect("saving a theme with no notice on show writes it and shows no notice", () => {
    const saved = Ref.makeUnsafe<ReadonlyArray<ThemeId>>([])

    return Effect.gen(function* () {
      const actor = yield* createEffectActor(commandsMachine)

      yield* savingTheme("nord")

      const afterSaving = yield* waitFor(actor, savedAndReady(saved))

      expect(Ref.getUnsafe(saved)).toEqual(["nord"])
      expect(afterSaving.context.notice).toEqual(Option.none())
    }).pipe(withServices({ theme: themeSaving((theme) => Ref.update(saved, Array.append(theme))) }))
  })

  it.effect("a theme that cannot be saved gets a notice saying why, logged as a warning", () =>
    Effect.gen(function* () {
      const { result: notice, lines } = yield* withLogLines(
        Effect.gen(function* () {
          const actor = yield* createEffectActor(commandsMachine)

          return yield* noticeAfter(actor, savingTheme("nord"))
        }),
      )

      expect(notice).toEqual(failed("Theme active; not saved: EACCES: permission denied"))
      expect(lines).toEqual([
        expect.stringMatching(
          /^level=WARN message="Theme active; not saved: EACCES: permission denied" cause="ThemeState\.ThemeNotSaved: Could not save the theme for future runs: EACCES: permission denied/,
        ),
      ])
    }).pipe(
      withServices({
        theme: themeSaving(() =>
          Effect.fail(ThemeNotSaved.make({ reason: "EACCES: permission denied", cause: "EACCES" })),
        ),
      }),
    ),
  )

  it.effect("a notice goes away five seconds after it appears, and a newer notice starts its own five seconds", () =>
    Effect.gen(function* () {
      const actor = yield* createEffectActor(commandsMachine)
      const notice = () => Option.map(actor.getSnapshot().context.notice, ({ text }): string => text)

      yield* noticeAfter(actor, copyingNothingSelected)
      yield* TestClock.adjust("4 seconds")

      const afterFour = notice()

      yield* noticeAfter(actor, send(actor, { type: "SESSION.EXPORT" }))
      yield* TestClock.adjust("4 seconds")

      const fourIntoTheNewer = notice()

      yield* TestClock.adjust("1 second")
      yield* waitFor(actor, (snapshot) => Option.isNone(snapshot.context.notice))

      expect([afterFour, fourIntoTheNewer, notice()]).toEqual([
        Option.some("Nothing to copy here"),
        Option.some("Exported 6 spans and 2 metrics to /state/exports/now.json"),
        Option.none(),
      ])
    }).pipe(withServices()),
  )
})
