import * as Array from "effect/Array"
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import type * as PlatformError from "effect/PlatformError"
import * as Record from "effect/Record"
import * as String from "effect/String"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { BunChildProcessSpawner, BunFileSystem, BunPath } from "@effect/platform-bun"
import { AppConfig } from "@efftui/config/AppConfig.ts"
import { Terminal } from "@efftui/terminal/Terminal.ts"

import { locationLabel } from "./SourceLocation.ts"
import type { SourceLocation } from "./SourceLocation.ts"
import { EditorFailed, NoEditor } from "./error.ts"

type Command = Array.NonEmptyReadonlyArray<string>

type Launch = Data.TaggedEnum<{
  Detached: { readonly command: Command }
  InTerminal: { readonly command: Command }
}>

const Launch = Data.taggedEnum<Launch>()

const wordsOf = Function.flow(String.trim, String.split(/\s+/), Array.filter(String.isNonEmpty))

const filledIn = (location: SourceLocation) =>
  Function.flow(
    String.replaceAll("{file}", location.path),
    String.replaceAll("{line}", `${location.line}`),
    String.replaceAll("{column}", `${location.column}`),
  )

const nonEmpty = (words: ReadonlyArray<string>): Option.Option<Command> =>
  Array.match(words, { onEmpty: () => Option.none(), onNonEmpty: Option.some })

const configuredLaunch = (template: string, location: SourceLocation) =>
  Function.pipe(
    template,
    wordsOf,
    Array.map(filledIn(location)),
    nonEmpty,
    Option.map((command) => Launch.Detached({ command })),
  )

type EditorLaunch = (editor: Command, location: SourceLocation) => Launch

type EditorArguments = (location: SourceLocation) => ReadonlyArray<string>

const inTerminal =
  (editorArguments: EditorArguments): EditorLaunch =>
  (editor, location) =>
    Launch.InTerminal({ command: Array.appendAll(editor, editorArguments(location)) })

const detached =
  (editorArguments: EditorArguments): EditorLaunch =>
  (editor, location) =>
    Launch.Detached({ command: Array.appendAll(editor, editorArguments(location)) })

const atLine: EditorArguments = (at) => [`+${at.line}`, at.path]

const goingTo: EditorArguments = (location) => ["-g", locationLabel(location)]

const atPosition: EditorArguments = (location) => [locationLabel(location)]

const fileOnly: EditorArguments = (at) => [at.path]

const knownEditors: Record.ReadonlyRecord<string, EditorLaunch> = {
  vi: inTerminal(atLine),
  vim: inTerminal(atLine),
  nvim: inTerminal(atLine),
  nano: inTerminal(atLine),
  emacs: inTerminal(atLine),
  hx: inTerminal(atLine),
  helix: inTerminal(atLine),
  micro: inTerminal(atLine),
  kak: inTerminal(atLine),
  less: inTerminal(atLine),
  gvim: detached(atLine),
  code: detached(goingTo),
  "code-insiders": detached(goingTo),
  codium: detached(goingTo),
  cursor: detached(goingTo),
  zed: detached(atPosition),
  subl: detached(atPosition),
}

const unknownEditor = inTerminal(fileOnly)

const programName = Function.flow(Array.headNonEmpty<string>, String.split("/"), Array.lastNonEmpty)

const environmentLaunch = (location: SourceLocation) => (editor: Command) => {
  const launch = Function.pipe(
    knownEditors,
    Record.get(programName(editor)),
    Option.getOrElse(() => unknownEditor),
  )

  return launch(editor, location)
}

const editorVariable = (name: string) =>
  Config.String(name).pipe(Config.option, Config.map(Option.flatMap(Function.flow(wordsOf, nonEmpty))), Effect.orDie)

const commandText = (command: Command) => Array.join(command, " ")

const launchFailed = (command: Command) => (cause: PlatformError.PlatformError) =>
  EditorFailed.make({ command: commandText(command), reason: cause.message, cause })

/**
 * Opens a source location in the user's editor and returns the editor's program name.
 *
 * The config file's `editor` command wins, with `{file}`, `{line}` and `{column}` filled in. It is started detached
 * and outlives the app, which suits a GUI editor. Otherwise the first non-empty `$VISUAL` or `$EDITOR` runs with the
 * location in the form its program takes: a known GUI editor starts detached, and any other editor gets the terminal
 * until it exits. An unknown editor gets the file alone. Fails with `NoEditor` when no editor is set, and with
 * `EditorFailed` when the editor cannot start or exits unsuccessfully.
 */
export class Editor extends Context.Service<
  Editor,
  {
    readonly open: (location: SourceLocation) => Effect.Effect<string, NoEditor | EditorFailed>
  }
>()("@markvella/efftui/editor/Editor") {}

export const editorLayer = Layer.effect(
  Editor,
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const terminal = yield* Terminal
    const { settings } = yield* AppConfig

    const launchFor = Effect.fnUntraced(function* (location: SourceLocation) {
      const maybeVisual = yield* editorVariable("VISUAL")
      const maybeEditor = yield* editorVariable("EDITOR")

      const maybeEnvironmentEditor = Option.orElse(maybeVisual, () => maybeEditor)
      const maybeConfigured = Option.flatMap(settings.editor, (template) => configuredLaunch(template, location))
      const maybeFromEnvironment = Option.map(maybeEnvironmentEditor, environmentLaunch(location))

      const maybeChosen = Option.orElse(maybeConfigured, () => maybeFromEnvironment)

      return yield* Effect.fromOption(maybeChosen, () => NoEditor.make({}))
    })

    const startDetached = Effect.fnUntraced(
      function* (command: Command) {
        const [program, ...args] = command

        const handle = yield* spawner.spawn(
          ChildProcess.make(program, args, {
            detached: true,
            stdin: "ignore",
            stdout: "ignore",
            stderr: "ignore",
            forceKillAfter: "5 seconds",
          }),
        )

        yield* Effect.asVoid(handle.unref)
      },
      Effect.scoped,
      (effect, command) => Effect.mapError(effect, launchFailed(command)),
    )

    const runInTerminal = Effect.fnUntraced(function* (command: Command) {
      const [program, ...args] = command

      yield* terminal
        .handOver(
          spawner.exitCode(
            ChildProcess.make(program, args, {
              detached: false,
              stdin: "inherit",
              stdout: "inherit",
              stderr: "inherit",
              // The user may have unsaved edits in it, so a slow editor is waited for and never killed.
              forceKillAfter: "Infinity",
            }),
          ),
        )
        .pipe(
          Effect.mapError(launchFailed(command)),
          Effect.filterOrFail(
            (exitCode) => exitCode === ChildProcessSpawner.ExitCode(0),
            (exitCode) =>
              EditorFailed.make({
                command: commandText(command),
                reason: `exited with code ${exitCode}`,
                cause: exitCode,
              }),
          ),
        )
    })

    const open = Effect.fn("Editor.open")(function* (location: SourceLocation) {
      const launch = yield* launchFor(location)

      yield* Launch.$match(launch, {
        Detached: (external) => startDetached(external.command),
        InTerminal: (external) => runInTerminal(external.command),
      })

      return Array.headNonEmpty(launch.command)
    })

    return Editor.of({ open })
  }),
).pipe(Layer.provide(BunChildProcessSpawner.layer.pipe(Layer.provide([BunFileSystem.layer, BunPath.layer]))))
