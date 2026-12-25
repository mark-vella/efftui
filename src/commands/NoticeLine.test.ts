import { expect } from "bun:test"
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
import * as TestHost from "effect/ui/testing/TestHost"

import { Editor } from "@efftui/editor/Editor.ts"
import type { SourceLocation } from "@efftui/editor/SourceLocation.ts"
import { EditorFailed, NoEditor } from "@efftui/editor/error.ts"
import type { KeyCommands } from "@efftui/keymap/KeyCommands.ts"
import { SessionWrites } from "@efftui/session/SessionWrites.ts"
import { SessionExportFailed } from "@efftui/session/error.ts"
import { SessionRevision } from "@efftui/session/writes.ts"
import { Terminal, terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import { ClipboardUnavailable } from "@efftui/terminal/error.ts"
import * as TestComponent from "@efftui/testing/component.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { withLogLines } from "@efftui/testing/log-lines.ts"
import { ThemeState } from "@efftui/theme/ThemeState.ts"
import type { ThemeId } from "@efftui/theme/catalog.ts"
import { ThemeNotSaved } from "@efftui/theme/error.ts"
import { displayText } from "@efftui/ui/display-text.ts"

import * as CommandRequests from "./CommandRequests.ts"
import { NoticeLine } from "./NoticeLine.ts"
import type { NoticeLineModel } from "./NoticeLine.ts"
import type { Notice } from "./answer.ts"
import type { Selected } from "./selection.ts"

const mountLine = TestHost.mount(NoticeLine, {}).pipe(Effect.tap((line) => TestComponent.reach(line, () => true)))

type MountedLine = Effect.Success<typeof mountLine>

type LineModel = typeof NoticeLineModel.Type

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

const exportedTo = (file: string, counts = { spans: 6, metrics: 2 }) =>
  Layer.mock(SessionWrites)({
    exportSession: () => Effect.succeed({ result: { file, ...counts }, revision: SessionRevision.make(1) }),
  })

const exportedOnce = (mayFinish: Deferred.Deferred<void>) =>
  Layer.mock(SessionWrites)({
    exportSession: () =>
      Deferred.await(mayFinish).pipe(
        Effect.as({ result: { file: "/late.json", spans: 1, metrics: 1 }, revision: SessionRevision.make(1) }),
      ),
  })

const themeSaving = (save: ThemeState["Service"]["save"]) =>
  Layer.succeed(ThemeState, ThemeState.of({ initial: "tokyo-night", save }))

type Services = {
  readonly terminal?: Layer.Layer<Terminal> | undefined
  readonly editor?: Layer.Layer<Editor> | undefined
  readonly session?: Layer.Layer<SessionWrites> | undefined
  readonly theme?: Layer.Layer<ThemeState> | undefined
}

const it = testEffect(
  Layer.mergeAll(TestComponent.componentHost, CommandRequests.commandRequestsLayer, Logger.layer([])),
)

const withServices = (services: Services = {}) => {
  const {
    terminal = terminalRecordingLayer(Ref.makeUnsafe<ReadonlyArray<string>>([])),
    editor = editorOpening("code"),
    session = exportedTo("/state/exports/now.json"),
    theme = themeSaving(() => Effect.void),
  } = services

  return Effect.provide([terminal, editor, session, theme])
}

const noticeAfter = Effect.fnUntraced(function* (
  line: MountedLine,
  command: Effect.Effect<void, never, CommandRequests.CommandRequests | KeyCommands>,
) {
  const maybeBefore = TestComponent.modelOf(line).notice

  yield* command

  const shown = yield* TestComponent.reach(line, (model) => model.notice !== maybeBefore && Option.isSome(model.notice))

  return Option.getOrUndefined(shown.notice)
})

const selected = (maybeCopy: Selected["copy"], at: Selected["location"] = Result.fail("no location")) =>
  Option.some({ copy: maybeCopy, location: at })

const requested = (request: CommandRequests.CommandRequest) =>
  CommandRequests.CommandRequests.use((requests) => requests.request(request))

const copying = (maybeCopy: Selected["copy"]) =>
  requested(CommandRequests.CommandRequest.cases.Copy.make({ selected: selected(maybeCopy) }))

const revealing = (at: Selected["location"]) =>
  requested(CommandRequests.CommandRequest.cases.Reveal.make({ selected: selected(Option.none(), at) }))

const copyingNothingSelected = requested(CommandRequests.CommandRequest.cases.Copy.make({ selected: Option.none() }))

const revealingNothingSelected = requested(
  CommandRequests.CommandRequest.cases.Reveal.make({ selected: Option.none() }),
)

const savingTheme = (theme: ThemeId) => requested(CommandRequests.CommandRequest.cases.SaveTheme.make({ theme }))

/** Completes `waiting` when the line asks for its next command, just before the wait for one starts. */
const requestsSignalling = (waiting: Deferred.Deferred<void>) =>
  Layer.effect(
    CommandRequests.CommandRequests,
    CommandRequests.CommandRequests.useSync((requests) =>
      CommandRequests.CommandRequests.of({
        ...requests,
        next: Deferred.succeed(waiting, undefined).pipe(Effect.andThen(requests.next)),
      }),
    ),
  )

const exportNoticeShown = (model: LineModel) =>
  Option.exists(model.notice, (notice) => String.startsWith("Exported")(notice.text))

const savedAndReady = (saved: Ref.Ref<ReadonlyArray<ThemeId>>) => (model: LineModel) =>
  model.running === 0 && saved.pipe(Ref.getUnsafe, Array.isReadonlyArrayNonEmpty)

const done = (text: string): Notice => ({ text: displayText(text), tone: "done" })

const failed = (text: string): Notice => ({ text: displayText(text), tone: "failed" })

it.effect("copy puts the selected text on the clipboard and says what it copied", () => {
  const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])

  return Effect.gen(function* () {
    const line = yield* mountLine
    const notice = yield* noticeAfter(line, copying(Option.some({ name: "http.route", text: "/orders\n?page=2" })))

    expect(Ref.getUnsafe(copies)).toEqual(["/orders\n?page=2"])
    expect(notice).toEqual(done("Copied http.route: /orders ?page=2"))
  }).pipe(withServices({ terminal: terminalRecordingLayer(copies) }))
})

it.effect("a clipboard send failure gets a cause-neutral notice with recovery", () =>
  Effect.gen(function* () {
    const { result: notice, lines } = yield* withLogLines(
      Effect.gen(function* () {
        const line = yield* mountLine

        return yield* noticeAfter(line, copying(Option.some({ name: "http.route", text: "/orders" })))
      }),
    )

    expect(notice).toEqual(failed("Could not copy http.route; try again or use an OSC 52 terminal"))
    expect(lines).toEqual([
      expect.stringMatching(
        /^level=WARN message="Command failed" cause="Terminal\.ClipboardUnavailable: Clipboard unavailable[^]* notice="Could not copy http\.route; try again or use an OSC 52 terminal"$/,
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
    const line = yield* mountLine
    const nothingSelected = yield* noticeAfter(line, copyingNothingSelected)
    const nothingToCopy = yield* noticeAfter(line, copying(Option.none()))

    expect(Ref.getUnsafe(copies)).toEqual([])
    expect([nothingSelected, nothingToCopy]).toEqual([failed("Nothing to copy here"), failed("Nothing to copy here")])
  }).pipe(withServices({ terminal: terminalRecordingLayer(copies) }))
})

it.effect("reveal on a selection without a location shows the pane's reason and opens nothing", () => {
  const opened = Ref.makeUnsafe<ReadonlyArray<SourceLocation>>([])

  return Effect.gen(function* () {
    const line = yield* mountLine
    const notice = yield* noticeAfter(line, revealing(Result.fail("request has no source location")))

    expect(Ref.getUnsafe(opened)).toEqual([])
    expect(notice).toEqual(failed("request has no source location"))
  }).pipe(withServices({ editor: editorOpening("code", opened) }))
})

it.effect("reveal with nothing selected says so and opens nothing", () => {
  const opened = Ref.makeUnsafe<ReadonlyArray<SourceLocation>>([])

  return Effect.gen(function* () {
    const line = yield* mountLine
    const notice = yield* noticeAfter(line, revealingNothingSelected)

    expect(Ref.getUnsafe(opened)).toEqual([])
    expect(notice).toEqual(failed("Nothing selected to reveal"))
  }).pipe(withServices({ editor: editorOpening("code", opened) }))
})

it.effect("reveal opens the selection's location in the editor and says where and with what", () => {
  const opened = Ref.makeUnsafe<ReadonlyArray<SourceLocation>>([])

  return Effect.gen(function* () {
    const line = yield* mountLine
    const notice = yield* noticeAfter(line, revealing(Result.succeed(location)))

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
      const line = yield* mountLine
      const notice = yield* noticeAfter(line, revealing(Result.succeed(location)))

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
    const line = yield* mountLine
    const notice = yield* noticeAfter(line, TestComponent.press("session.export"))

    expect(notice).toEqual(done("Exported 6 spans and 2 metrics to /state/exports/now.json"))
  }).pipe(withServices()),
)

it.effect("export of one span and one metric names each in the singular", () =>
  Effect.gen(function* () {
    const line = yield* mountLine
    const notice = yield* noticeAfter(line, TestComponent.press("session.export"))

    expect(notice).toEqual(done("Exported 1 span and 1 metric to /state/exports/now.json"))
  }).pipe(withServices({ session: exportedTo("/state/exports/now.json", { spans: 1, metrics: 1 }) })),
)

it.live(
  "while the line waits for a command, an export sent in the same instant a copy is queued runs after the copy, and neither is lost",
  () => {
    const copies = Ref.makeUnsafe<ReadonlyArray<string>>([])
    const waiting = Deferred.makeUnsafe<void>()

    return Effect.gen(function* () {
      const line = yield* mountLine

      yield* Deferred.await(waiting)
      yield* copying(Option.some({ name: "http.route", text: "/orders" }))
      yield* TestComponent.press("session.export")

      const exported = yield* TestComponent.reach(line, exportNoticeShown)

      expect({ copies: Ref.getUnsafe(copies), notice: Option.getOrUndefined(exported.notice) }).toEqual({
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
    const line = yield* mountLine

    yield* copying(Option.some({ name: "http.route", text: "/orders" }))
    yield* Deferred.await(copyStarted)
    yield* TestComponent.reach(line, (model) => model.running === 1)
    yield* TestComponent.press("session.export")

    const whileCopying = yield* TestComponent.reach(line, (model) => model.running === 2 || Option.isSome(model.notice))

    expect(whileCopying.notice).toEqual(Option.none())

    yield* Deferred.succeed(copyMayFinish, undefined)

    const exported = yield* TestComponent.reach(line, exportNoticeShown)

    expect({ copies: Ref.getUnsafe(copies), notice: Option.getOrUndefined(exported.notice) }).toEqual({
      copies: ["/orders"],
      notice: done("Exported 6 spans and 2 metrics to /state/exports/now.json"),
    })
  }).pipe(withServices({ terminal: slowCopy }))
})

it.effect("a command that interrupts itself leaves the line working, and later notices still go away", () =>
  Effect.gen(function* () {
    const line = yield* mountLine

    yield* copying(Option.some({ name: "http.route", text: "/orders" }))
    yield* noticeAfter(line, TestComponent.press("session.export"))
    yield* TestClock.adjust("5 seconds")

    const later = yield* TestComponent.reach(line, () => true)

    expect(later).toEqual({ notice: Option.none(), running: 0 })
  }).pipe(withServices({ terminal: Layer.mock(Terminal)({ copy: () => Effect.interrupt }) })),
)

it.effect("a failed export says why", () =>
  Effect.gen(function* () {
    const line = yield* mountLine
    const notice = yield* noticeAfter(line, TestComponent.press("session.export"))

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

it.effect("saving a theme writes it and leaves the notice on show as it was, still going away in five seconds", () => {
  const saved = Ref.makeUnsafe<ReadonlyArray<ThemeId>>([])

  return Effect.gen(function* () {
    const line = yield* mountLine

    yield* noticeAfter(line, copyingNothingSelected)
    yield* savingTheme("nord")

    const afterSaving = yield* TestComponent.reach(line, savedAndReady(saved))

    yield* TestClock.adjust("5 seconds")

    const expired = yield* TestComponent.reach(line, (model) => Option.isNone(model.notice))

    expect(Ref.getUnsafe(saved)).toEqual(["nord"])
    expect([afterSaving.notice, expired.notice]).toEqual([Option.some(failed("Nothing to copy here")), Option.none()])
  }).pipe(withServices({ theme: themeSaving((theme) => Ref.update(saved, Array.append(theme))) }))
})

it.effect("saving a theme with no notice on show writes it and shows no notice", () => {
  const saved = Ref.makeUnsafe<ReadonlyArray<ThemeId>>([])

  return Effect.gen(function* () {
    const line = yield* mountLine

    yield* savingTheme("nord")

    const afterSaving = yield* TestComponent.reach(line, savedAndReady(saved))

    expect(Ref.getUnsafe(saved)).toEqual(["nord"])
    expect(afterSaving.notice).toEqual(Option.none())
  }).pipe(withServices({ theme: themeSaving((theme) => Ref.update(saved, Array.append(theme))) }))
})

it.effect("a theme that cannot be saved gets a notice saying why, logged as a warning", () =>
  Effect.gen(function* () {
    const { result: notice, lines } = yield* withLogLines(
      Effect.gen(function* () {
        const line = yield* mountLine

        return yield* noticeAfter(line, savingTheme("nord"))
      }),
    )

    expect(notice).toEqual(failed("Theme active; not saved: EACCES: permission denied"))
    expect(lines).toEqual([
      expect.stringMatching(
        /^level=WARN message="Command failed" cause="ThemeState\.ThemeNotSaved: Could not save the theme for future runs: EACCES: permission denied[^]* notice="Theme active; not saved: EACCES: permission denied"$/,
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
    const line = yield* mountLine
    const notice = () => Option.map(TestComponent.modelOf(line).notice, (shown): string => shown.text)

    yield* noticeAfter(line, copyingNothingSelected)
    yield* TestClock.adjust("4 seconds")

    const maybeAfterFour = notice()

    yield* noticeAfter(line, TestComponent.press("session.export"))
    yield* TestClock.adjust("4 seconds")

    const maybeFourIntoTheNewer = notice()

    yield* TestClock.adjust("1 second")
    yield* TestComponent.reach(line, (model) => Option.isNone(model.notice))

    expect([maybeAfterFour, maybeFourIntoTheNewer, notice()]).toEqual([
      Option.some("Nothing to copy here"),
      Option.some("Exported 6 spans and 2 metrics to /state/exports/now.json"),
      Option.none(),
    ])
  }).pipe(withServices()),
)

it.effect("a notice stays past its five seconds while a newer command runs", () => {
  const exportMayFinish = Deferred.makeUnsafe<void>()

  return Effect.gen(function* () {
    const line = yield* mountLine

    yield* noticeAfter(line, copyingNothingSelected)
    yield* TestComponent.press("session.export")
    yield* TestComponent.reach(line, (model) => model.running === 1)
    yield* TestClock.adjust("6 seconds")

    const maybeWhileRunning = TestComponent.modelOf(line).notice

    yield* Deferred.succeed(exportMayFinish, undefined)

    const exported = yield* TestComponent.reach(line, exportNoticeShown)

    expect([maybeWhileRunning, exported.notice]).toEqual([
      Option.some(failed("Nothing to copy here")),
      Option.some(done("Exported 1 span and 1 metric to /late.json")),
    ])
  }).pipe(withServices({ session: exportedOnce(exportMayFinish) }))
})

it.effect("a notice stays past its five seconds while a command that waited for its turn runs", () => {
  const copyMayFinish = Deferred.makeUnsafe<void>()
  const exportMayFinish = Deferred.makeUnsafe<void>()

  return Effect.gen(function* () {
    const line = yield* mountLine

    yield* copying(Option.some({ name: "http.route", text: "/orders" }))
    yield* TestComponent.press("session.export")
    yield* TestComponent.reach(line, (model) => model.running === 2)
    yield* Deferred.succeed(copyMayFinish, undefined)
    yield* TestComponent.reach(line, (model) => model.running === 1)
    yield* TestClock.adjust("6 seconds")

    const whileRunning = yield* TestComponent.reach(line, () => true)

    yield* Deferred.succeed(exportMayFinish, undefined)

    const exported = yield* TestComponent.reach(line, exportNoticeShown)

    expect([whileRunning.notice, exported.notice]).toEqual([
      Option.some(done("Copied http.route: /orders")),
      Option.some(done("Exported 1 span and 1 metric to /late.json")),
    ])
  }).pipe(
    withServices({
      terminal: Layer.mock(Terminal)({ copy: () => Deferred.await(copyMayFinish) }),
      session: exportedOnce(exportMayFinish),
    }),
  )
})
