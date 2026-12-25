import { expect } from "bun:test"
import * as Array from "effect/Array"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import * as Ref from "effect/Ref"
import * as Schedule from "effect/Schedule"
import * as String from "effect/String"

import { BunServices } from "@effect/platform-bun"
import { jsonLiteral } from "@efftui/debugger/json-literal.ts"
import { Terminal, terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import { appConfigTestLayer } from "@efftui/testing/app-layer.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { Editor, editorLayer } from "./Editor.ts"
import { EditorFailed, NoEditor } from "./error.ts"

const it = testEffect(BunServices.layer)

const location = { path: "/srv/app/src/main.ts", line: 12, column: 3 }

const recordingEditor = (exitCode: number) => `#!/bin/sh
printf '%s\\n' "$@" > "$(dirname "$0")/args"
exit ${exitCode}
`

const sessionRecordingEditor = `#!/bin/sh
echo $(ps -o sid= -p $$) $(ps -o sid= -p $PPID) > "$(dirname "$0")/args"
`

const slowToCloseEditor = `#!/bin/sh
trap '' TERM
printf open > "$(dirname "$0")/args"
sleep 7
echo edits > "$(dirname "$0")/args.saved"
`

const editorScript = Effect.fnUntraced(function* (
  options: { readonly name?: string | undefined; readonly contents?: string | undefined } = {},
) {
  const { name = "editor.sh", contents = recordingEditor(0) } = options
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped()
  const script = path.join(directory, name)

  yield* fs.writeFileString(script, contents)
  yield* fs.chmod(script, 0o755)

  return { script, argsFile: path.join(directory, "args") }
})

const argsOnceWritten = (argsFile: string) =>
  FileSystem.FileSystem.use((fs) => fs.readFileString(argsFile)).pipe(
    Effect.filterOrFail(String.isNonEmpty),
    Effect.retry({ schedule: Schedule.spaced("20 millis"), times: 100 }),
  )

const argsWritten = (argsFile: string) =>
  FileSystem.FileSystem.use((fs) => fs.exists(argsFile)).pipe(Effect.orDie, Effect.provide(BunServices.layer))

/** A terminal that records, around each hand-over, whether the editor had already written its arguments. */
const handOverRecording = (argsFile: string, handOvers: Ref.Ref<ReadonlyArray<string>>) =>
  Layer.succeed(
    Terminal,
    Terminal.of({
      copy: Effect.fn("Terminal.copy")(() => Effect.void),
      handOver: Effect.fnUntraced(function* <A, E, R>(effect: Effect.Effect<A, E, R>) {
        const before = yield* argsWritten(argsFile)
        const result = yield* effect
        const after = yield* argsWritten(argsFile)

        yield* Ref.update(handOvers, Array.append(`args written before: ${before}, after: ${after}`))

        return result
      }),
    }),
  )

type Setup = {
  readonly editorCommand?: string | undefined
  readonly environment?: Record<string, string> | undefined
  readonly terminal: Layer.Layer<Terminal>
}

const withEditor = (setup: Setup) =>
  Effect.provide([
    editorLayer.pipe(
      Layer.provide([
        setup.terminal,
        appConfigTestLayer(setup.editorCommand === undefined ? {} : { editor: setup.editorCommand }),
      ]),
    ),
    ConfigProvider.layer(ConfigProvider.fromUnknown(setup.environment ?? {})),
  ])

const open = Editor.use((editor) => editor.open(location))

const noTerminal = terminalRecordingLayer(Ref.makeUnsafe<ReadonlyArray<string>>([]))

it.live(
  "the config file's editor command starts detached with the location filled in, ahead of $VISUAL and $EDITOR",
  () =>
    Effect.gen(function* () {
      const { script, argsFile } = yield* editorScript()
      const handOvers = Ref.makeUnsafe<ReadonlyArray<string>>([])

      const program = yield* open.pipe(
        withEditor({
          editorCommand: `${script} --goto {file}:{line}:{column}`,
          environment: { VISUAL: "/bin/false", EDITOR: "/bin/false" },
          terminal: handOverRecording(argsFile, handOvers),
        }),
      )

      const args = yield* argsOnceWritten(argsFile)

      expect({ opened: program === script, args, handOvers: Ref.getUnsafe(handOvers) }).toEqual({
        opened: true,
        args: "--goto\n/srv/app/src/main.ts:12:3\n",
        handOvers: [],
      })
    }),
)

for (const [variable, environment] of [
  ["$VISUAL", (script: string) => ({ VISUAL: script, EDITOR: "/bin/false" })],
  ["$EDITOR when $VISUAL is unset", (script: string) => ({ EDITOR: script })],
  ["$EDITOR when $VISUAL is blank", (script: string) => ({ VISUAL: " ", EDITOR: script })],
] as const) {
  it.live(`${variable} runs as <editor> +line file with the terminal handed over until it exits`, () =>
    Effect.gen(function* () {
      const { script, argsFile } = yield* editorScript({ name: "vim" })
      const handOvers = Ref.makeUnsafe<ReadonlyArray<string>>([])

      yield* open.pipe(
        withEditor({ environment: environment(script), terminal: handOverRecording(argsFile, handOvers) }),
      )

      const args = yield* argsOnceWritten(argsFile)

      expect({ args, handOvers: Ref.getUnsafe(handOvers) }).toEqual({
        args: "+12\n/srv/app/src/main.ts\n",
        handOvers: ["args written before: false, after: true"],
      })
    }),
  )
}

const handOversWhen = {
  "in the terminal": ["args written before: false, after: true"],
  detached: [],
}

for (const [name, flags, args, launch] of [
  ["vi", "", "+12\n/srv/app/src/main.ts\n", "in the terminal"],
  ["nvim", "", "+12\n/srv/app/src/main.ts\n", "in the terminal"],
  ["nano", "", "+12\n/srv/app/src/main.ts\n", "in the terminal"],
  ["emacs", " -nw", "-nw\n+12\n/srv/app/src/main.ts\n", "in the terminal"],
  ["hx", "", "+12\n/srv/app/src/main.ts\n", "in the terminal"],
  ["helix", "", "+12\n/srv/app/src/main.ts\n", "in the terminal"],
  ["micro", "", "+12\n/srv/app/src/main.ts\n", "in the terminal"],
  ["kak", "", "+12\n/srv/app/src/main.ts\n", "in the terminal"],
  ["less", "", "+12\n/srv/app/src/main.ts\n", "in the terminal"],
  ["gvim", "", "+12\n/srv/app/src/main.ts\n", "detached"],
  ["code", " --wait", "--wait\n-g\n/srv/app/src/main.ts:12:3\n", "detached"],
  ["code-insiders", "", "-g\n/srv/app/src/main.ts:12:3\n", "detached"],
  ["codium", "", "-g\n/srv/app/src/main.ts:12:3\n", "detached"],
  ["cursor", "", "-g\n/srv/app/src/main.ts:12:3\n", "detached"],
  ["zed", "", "/srv/app/src/main.ts:12:3\n", "detached"],
  ["subl", "", "/srv/app/src/main.ts:12:3\n", "detached"],
  ["my-editor", "", "/srv/app/src/main.ts\n", "in the terminal"],
] as const) {
  it.live(`$EDITOR ${name}${flags} opens with the arguments ${jsonLiteral(args)}, ${launch}`, () =>
    Effect.gen(function* () {
      const { script, argsFile } = yield* editorScript({ name })
      const recorded = Ref.makeUnsafe<ReadonlyArray<string>>([])

      const program = yield* open.pipe(
        withEditor({
          environment: { EDITOR: `${script}${flags}` },
          terminal: handOverRecording(argsFile, recorded),
        }),
      )

      const written = yield* argsOnceWritten(argsFile)
      expect({ program, args: written, handOvers: Ref.getUnsafe(recorded) }).toEqual({
        program: expect.stringMatching(new RegExp(`/${name}$`)),
        args,
        handOvers: handOversWhen[launch],
      })
    }),
  )
}

it.live("a terminal editor runs in the app's own session, so it can use the terminal the app hands over", () =>
  Effect.gen(function* () {
    const { script, argsFile } = yield* editorScript({ name: "vim", contents: sessionRecordingEditor })

    yield* open.pipe(withEditor({ environment: { EDITOR: script }, terminal: noTerminal }))

    const sessions = yield* argsOnceWritten(argsFile)
    const [editorSession, appSession] = sessions.trim().split(/\s+/)

    expect(editorSession).toMatch(/^\d+$/)
    expect(editorSession).toBe(appSession)
  }),
)

it.live(
  "a terminal editor that ignores SIGTERM is waited for, so its edits are saved, when the app ends while it is open",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { script, argsFile } = yield* editorScript({ name: "vim", contents: slowToCloseEditor })

      const opening = yield* open.pipe(
        withEditor({ environment: { EDITOR: script }, terminal: noTerminal }),
        Effect.forkScoped,
      )

      yield* argsOnceWritten(argsFile)
      yield* Fiber.interrupt(opening)

      const saved = yield* fs.readFileString(`${argsFile}.saved`)

      expect(saved).toBe("edits\n")
    }),
  12_000,
)

it.effect("with no editor command, $VISUAL or $EDITOR, opening fails with NoEditor", () =>
  Effect.gen(function* () {
    const error = yield* open.pipe(withEditor({ terminal: noTerminal }), Effect.flip)

    expect(error).toBeInstanceOf(NoEditor)
  }),
)

it.live("an editor command that cannot start fails with EditorFailed naming the command", () =>
  Effect.gen(function* () {
    const error = yield* open.pipe(
      withEditor({ editorCommand: "/nonexistent/editor {file}", terminal: noTerminal }),
      Effect.flip,
    )

    expect(error).toBeInstanceOf(EditorFailed)
    expect(error.message).toStartWith("Editor failed: /nonexistent/editor /srv/app/src/main.ts: ")
  }),
)

it.live("a terminal editor that exits unsuccessfully fails with EditorFailed and its exit code", () =>
  Effect.gen(function* () {
    const { script } = yield* editorScript({ name: "vim", contents: recordingEditor(3) })
    const error = yield* open.pipe(withEditor({ environment: { EDITOR: script }, terminal: noTerminal }), Effect.flip)

    expect(error).toBeInstanceOf(EditorFailed)
    expect(error.message).toEndWith(
      " +12 /srv/app/src/main.ts: exited with code 3. Check that the editor command works outside efftui.",
    )
  }),
)
