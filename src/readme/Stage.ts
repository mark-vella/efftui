import * as ConfigProvider from "effect/ConfigProvider"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import * as Ref from "effect/Ref"
import * as Schedule from "effect/Schedule"
import * as Scope from "effect/Scope"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { mountApp } from "@efftui/app/mount.tsx"
import { appLayer } from "@efftui/app/runtime.ts"
import { jsonLiteral } from "@efftui/debugger/json-literal.ts"
import { terminalRecordingLayer } from "@efftui/terminal/Terminal.ts"
import type { BuiltInThemeId } from "@efftui/theme/catalog.ts"
import type { CapturedFrame } from "@opentui/core"
import { createTestRenderer } from "@opentui/core/testing"
import type { TestRendererSetup } from "@opentui/core/testing"

import { CommandFailed, SceneTimedOut } from "./error.ts"

export type Key = Parameters<TestRendererSetup["mockInput"]["pressKey"]>[0]

export type Modifiers = { readonly ctrl?: boolean; readonly shift?: boolean }

export type StageOptions = {
  readonly root: string
  readonly width: number
  readonly height: number
  readonly port: number
  readonly theme: BuiltInThemeId
}

/** The real app, mounted in OpenTUI's test renderer on a throwaway home, and the demo programs that feed it. */
export type Stage = {
  readonly port: number
  readonly inspectPort: number
  /** Draws a frame and returns its cells with their colours. */
  readonly capture: Effect.Effect<CapturedFrame>
  readonly key: (key: Key, modifiers?: Modifiers) => Effect.Effect<void>
  readonly keys: (...keys: ReadonlyArray<Key>) => Effect.Effect<void>
  readonly leader: (...keys: ReadonlyArray<Key>) => Effect.Effect<void>
  readonly enter: Effect.Effect<void>
  readonly paste: (text: string) => Effect.Effect<void>
  /** Draws frames until one shows `text`, failing with the last frame once `budget` has passed. */
  readonly until: (text: string, budget?: Duration.Input) => Effect.Effect<string, SceneTimedOut>
  /** Draws frames until one no longer shows `text`, failing with the last frame once `budget` has passed. */
  readonly untilGone: (text: string, budget?: Duration.Input) => Effect.Effect<string, SceneTimedOut>
  /** Runs the showcase app, connected to the app's DevTools server, until the handle is killed or the stage closes. */
  readonly showcase: Effect.Effect<ChildProcessSpawner.ChildProcessHandle, CommandFailed>
  /** Runs the demo debuggee under the Bun inspector on `inspectPort`, until the stage closes. */
  readonly debuggee: Effect.Effect<ChildProcessSpawner.ChildProcessHandle, CommandFailed>
}

/**
 * Opens a stage for `options`. The app reads its config and writes its state under a temporary home, given to the app
 * through its `ConfigProvider` and to the demo programs through their environment, so nothing reaches the real config
 * or state directories. Closing the scope stops the programs, unmounts the app and removes the home.
 */
export const openStage = Effect.fn("Readme.openStage")(function* (options: StageOptions) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const scope = yield* Scope.Scope

  const home = yield* fs.makeTempDirectoryScoped({ prefix: "efftui-readme-" })

  const sandbox = {
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_STATE_HOME: path.join(home, "state"),
  }

  yield* fs.makeDirectory(path.join(sandbox.XDG_CONFIG_HOME, "efftui"), { recursive: true })
  yield* fs.writeFileString(
    path.join(sandbox.XDG_CONFIG_HOME, "efftui", "config.json"),
    jsonLiteral({ server: { port: options.port }, theme: options.theme }),
  )

  const setup = yield* Effect.acquireRelease(
    Effect.promise(() =>
      createTestRenderer({ width: options.width, height: options.height, kittyKeyboard: true, exitOnCtrlC: false }),
    ),
    (created) => Effect.sync(() => created.renderer.destroy()),
  )

  const copies = yield* Ref.make<ReadonlyArray<string>>([])

  const layer = copies.pipe(
    terminalRecordingLayer,
    appLayer,
    Layer.provideMerge(ConfigProvider.layerAdd(ConfigProvider.fromUnknown(sandbox), { asPrimary: true })),
  )

  yield* mountApp(setup.renderer, layer).pipe(Effect.orDie)

  const render = Effect.sleep(Duration.millis(5)).pipe(
    Effect.andThen(Effect.promise(() => setup.renderOnce())),
    Effect.map(() => setup.captureCharFrame()),
  )

  const capture = render.pipe(Effect.map(() => setup.captureSpans()))

  const key = (pressed: Key, modifiers: Modifiers = {}) =>
    Effect.sync(() => setup.mockInput.pressKey(pressed, modifiers)).pipe(Effect.andThen(render), Effect.asVoid)

  const keys = (...names: ReadonlyArray<Key>) =>
    Effect.forEach(names, (name) => key(name), { concurrency: 1, discard: true })

  const leader = (...names: ReadonlyArray<Key>) => key("x", { ctrl: true }).pipe(Effect.andThen(keys(...names)))

  const enter = Effect.sync(() => setup.mockInput.pressEnter()).pipe(Effect.andThen(render), Effect.asVoid)

  const paste = (text: string) =>
    Effect.promise(() => setup.mockInput.pasteBracketedText(text)).pipe(Effect.andThen(render), Effect.asVoid)

  const frameWhere = (
    shows: (frame: string) => boolean,
    expected: string,
    budget: Duration.Input = Duration.seconds(15),
  ) =>
    render.pipe(
      Effect.repeat({ until: shows, schedule: Schedule.spaced(Duration.millis(50)) }),
      Effect.timeoutOrElse({
        duration: budget,
        orElse: () => render.pipe(Effect.flatMap((frame) => Effect.fail(SceneTimedOut.make({ expected, frame })))),
      }),
      Effect.withSpan("Readme.frameWhere", { attributes: { expected } }),
    )

  const until = (text: string, budget?: Duration.Input) =>
    frameWhere((frame) => frame.includes(text), jsonLiteral(text), budget)

  const untilGone = (text: string, budget?: Duration.Input) =>
    frameWhere((frame) => !frame.includes(text), `no ${jsonLiteral(text)}`, budget)

  const inspectPort = options.port + 1

  const spawnBun = (label: string, args: ReadonlyArray<string>, env: Record<string, string> = {}) =>
    spawner
      .spawn(
        ChildProcess.make("bun", args, {
          cwd: options.root,
          env: { ...sandbox, ...env },
          extendEnv: true,
          stdin: "pipe",
          stdout: "ignore",
          stderr: "ignore",
          forceKillAfter: "5 seconds",
        }),
      )
      .pipe(
        Scope.provide(scope),
        Effect.mapError((cause) => CommandFailed.make({ command: label, detail: cause.message, cause })),
        Effect.withSpan(`Readme.spawn ${label}`),
      )

  const showcase = spawnBun("showcase", ["src/demo/showcase.ts"], {
    DEVTOOLS_URL: `ws://localhost:${options.port}/?name=showcase`,
  })

  const debuggee = spawnBun("debuggee", [`--inspect=127.0.0.1:${inspectPort}/demo`, "src/demo/debuggee.ts"])

  const stage: Stage = {
    port: options.port,
    inspectPort,
    capture,
    key,
    keys,
    leader,
    enter,
    paste,
    until,
    untilGone,
    showcase,
    debuggee,
  }

  return stage
})
