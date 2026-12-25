import { expect } from "bun:test"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Ref from "effect/Ref"
import * as Stream from "effect/Stream"
import * as String from "effect/String"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { BunServices } from "@effect/platform-bun"
import { testEffect } from "@efftui/testing/effect-test.ts"
import * as ServeProcess from "@efftui/testing/serve-process.ts"

const it = testEffect(BunServices.layer)

const processBudget = 20_000

const takesTerminal = "\u001b[?1049h"

const restoresTerminal = "\u001b[?1049l"

const ctrlX = "\u0018"

const holdsTerminal = (written: string) => written.lastIndexOf(takesTerminal) > written.lastIndexOf(restoresTerminal)

/** Runs `src/testing/tui-program.ts`, whose export and editor last until `mayEnd`, interrupted or not. */
const startTui = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const home = yield* ServeProcess.throwawayHome
  const environment = yield* ServeProcess.environmentIn(home)

  const handle = yield* spawner.spawn(
    ChildProcess.make(process.execPath, [path.resolve(import.meta.dirname, "../testing/tui-program.ts")], {
      env: { ...environment, TERM: "xterm-256color", TUI_PROGRAM_DIRECTORY: home },
      extendEnv: false,
      stdin: { stream: "pipe", endOnDone: false },
      forceKillAfter: "1 second",
    }),
  )

  const written = yield* Ref.make("")
  const errors = yield* Ref.make("")

  yield* handle.stdout.pipe(
    Stream.decodeText(),
    Stream.runForEach((text) => Ref.update(written, String.concat(text))),
    Effect.forkScoped,
  )
  yield* handle.stderr.pipe(
    Stream.decodeText(),
    Stream.runForEach((text) => Ref.update(errors, String.concat(text))),
    Effect.forkScoped,
  )

  const printed = (text: string) =>
    Ref.get(written).pipe(Effect.map(Option.liftPredicate(String.includes(text))), ServeProcess.eventually())

  yield* printed("quit")

  const reached = (file: string) =>
    fs.exists(path.join(home, file)).pipe(Effect.map(Option.liftPredicate(Boolean)), ServeProcess.eventually())

  return {
    handle,
    written: Ref.get(written),
    errors: Ref.get(errors),
    printed,
    reached,
    typed: (keys: string) => Stream.make(keys).pipe(Stream.encodeText, Stream.run(handle.stdin)),
    mayEnd: (name: string) => fs.writeFileString(path.join(home, `${name}-may-end`), ""),
    ended: (name: string) => fs.exists(path.join(home, `${name}-ended`)),
  }
})

const exitCode = ChildProcessSpawner.ExitCode

for (const [key, name] of [
  ["q", "q"],
  ["\u0003", "ctrl+c"],
] as const) {
  it.live(
    `${name} restores the terminal while an export still runs, and the process ends with 0 once the export has`,
    () =>
      Effect.gen(function* () {
        const tui = yield* startTui

        yield* tui.typed(`${ctrlX}e`)
        yield* tui.reached("export-started")
        yield* tui.typed(key)
        yield* tui.printed(restoresTerminal)

        const endedBefore = yield* tui.ended("export")

        yield* tui.mayEnd("export")

        const code = yield* tui.handle.exitCode
        const endedAfter = yield* tui.ended("export")

        expect({ endedBefore, endedAfter, code }).toEqual({ endedBefore: false, endedAfter: true, code: exitCode(0) })
      }),
    processBudget,
  )
}

it.live(
  "SIGTERM restores the terminal while an export still runs, and the process ends with 130 once the export has",
  () =>
    Effect.gen(function* () {
      const tui = yield* startTui

      yield* tui.typed(`${ctrlX}e`)
      yield* tui.reached("export-started")
      yield* tui.handle.kill({ killSignal: "SIGTERM" }).pipe(Effect.forkScoped)
      yield* tui.printed(restoresTerminal)
      yield* tui.mayEnd("export")

      const code = yield* tui.handle.exitCode
      const ended = yield* tui.ended("export")

      expect({ ended, code }).toEqual({ ended: true, code: exitCode(130) })
    }),
  processBudget,
)

it.live(
  "ctrl+c with the help open ends with 0 and prints no error",
  () =>
    Effect.gen(function* () {
      const tui = yield* startTui

      yield* tui.typed("?")
      yield* tui.printed("Open the leader menu")
      yield* tui.typed("\u0003")

      const code = yield* tui.handle.exitCode
      const errors = yield* tui.errors

      expect({ code, errors }).toEqual({ code: exitCode(0), errors: "" })
    }),
  processBudget,
)

it.live(
  "after the shell crashed with the help open, its cause is on the screen, and q restores the terminal and ends with 0",
  () =>
    Effect.gen(function* () {
      const tui = yield* startTui

      yield* tui.typed("?")
      yield* tui.printed("Open the leader menu")
      yield* tui.mayEnd("theme")
      yield* tui.printed("the background broke")

      const crashed = yield* tui.written

      yield* tui.typed("q")

      const code = yield* tui.handle.exitCode
      const all = yield* tui.written

      expect([holdsTerminal(crashed), holdsTerminal(all)]).toEqual([true, false])
      expect(code).toBe(exitCode(0))
    }),
  processBudget,
)

it.live(
  "a session that turns out incompatible restores the terminal and ends the app with 1 and the reason",
  () =>
    Effect.gen(function* () {
      const tui = yield* startTui

      yield* tui.mayEnd("compatible")

      const code = yield* tui.handle.exitCode
      const written = yield* tui.written
      const errors = yield* tui.errors

      expect({ code, held: holdsTerminal(written) }).toEqual({ code: exitCode(1), held: false })
      expect(written + errors).toContain("cannot read its protocol")
    }),
  processBudget,
)

it.live(
  "SIGHUP restores the terminal",
  () =>
    Effect.gen(function* () {
      const tui = yield* startTui

      yield* tui.handle.kill({ killSignal: "SIGHUP" }).pipe(Effect.forkScoped)
      yield* tui.printed(restoresTerminal)
    }),
  processBudget,
)

it.live(
  "the editor gets the terminal, and the app takes it back and reads keys again once the editor ends",
  () =>
    Effect.gen(function* () {
      const tui = yield* startTui

      yield* tui.typed("]o")
      yield* tui.reached("editor-started")

      const handedOver = yield* tui.written

      yield* tui.mayEnd("editor")
      yield* tui.reached("editor-ended")
      yield* tui.printed("Opened")
      yield* tui.typed("q")

      const code = yield* tui.handle.exitCode
      const all = yield* tui.written

      const handedBack = all.slice(handedOver.length)

      expect(holdsTerminal(handedOver)).toBe(false)
      expect([handedBack.includes(takesTerminal), holdsTerminal(handedBack)]).toEqual([true, false])
      expect(code).toBe(exitCode(0))
    }),
  processBudget,
)

it.live(
  "SIGTERM while the editor has the terminal writes nothing over the editor, waits for it, ends with 130 and prints no error",
  () =>
    Effect.gen(function* () {
      const tui = yield* startTui

      yield* tui.typed("]o")
      yield* tui.reached("editor-started")

      const handedOver = yield* tui.written

      yield* tui.handle.kill({ killSignal: "SIGTERM" }).pipe(Effect.forkScoped)
      yield* tui.reached("editor-interrupted")

      const whileEditing = yield* tui.written

      yield* tui.mayEnd("editor")

      const code = yield* tui.handle.exitCode
      const ended = yield* tui.ended("editor")
      const all = yield* tui.written
      const errors = yield* tui.errors

      expect(whileEditing.length).toBe(handedOver.length)
      expect({ ended, code, errors, heldAtTheEnd: holdsTerminal(all) }).toEqual({
        ended: true,
        code: exitCode(130),
        errors: "",
        heldAtTheEnd: false,
      })
    }),
  processBudget,
)
