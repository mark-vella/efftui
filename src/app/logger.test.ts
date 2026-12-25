import { describe, expect, spyOn } from "bun:test"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as Fiber from "effect/Fiber"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import * as TestConsole from "effect/testing/TestConsole"

import { BunServices } from "@effect/platform-bun"
import { testEffect } from "@efftui/testing/effect-test.ts"

import { withStateFileLogs } from "./logger.ts"

const it = testEffect(BunServices.layer)

const withEnvironment = (environment: Record<string, string>) =>
  Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromUnknown(environment)))

const logServerStarted = (environment: Record<string, string>) =>
  Effect.logInfo("server started").pipe(
    Effect.provide(withStateFileLogs(Layer.empty).pipe(withEnvironment(environment))),
  )

const serviceLoggingWhileBuilt = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* Effect.logInfo("collector starting")

    const collector = yield* Effect.forkScoped(Effect.logInfo("collector running"))

    yield* Fiber.join(collector)
  }),
)

const terminalWritesDuring = Effect.fnUntraced(function* <A, E, R>(effect: Effect.Effect<A, E, R>) {
  const consoleSpies = yield* Effect.acquireRelease(
    Effect.sync(() => [spyOn(console, "log"), spyOn(console, "error"), spyOn(console, "warn")]),
    (spies) => Effect.sync(() => spies.forEach((spy) => spy.mockRestore())),
  )

  const result = yield* effect
  const logLines = yield* TestConsole.logLines
  const errorLines = yield* TestConsole.errorLines

  return { result, writes: [...consoleSpies.flatMap((spy) => spy.mock.calls), ...logLines, ...errorLines] }
})

const logLinesWith = Effect.fnUntraced(function* (
  environment: (directory: string) => Record<string, string>,
  logFile: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped()

  yield* logServerStarted(environment(directory))

  const contents = yield* fs.readFileString(path.join(directory, ...logFile))

  return contents.trim().split("\n")
}, Effect.scoped)

describe("withStateFileLogs", () => {
  it.live("appends each log line to $XDG_STATE_HOME/efftui/log/tui.log and nothing to the terminal", () =>
    Effect.gen(function* () {
      const { result: lines, writes } = yield* terminalWritesDuring(
        logLinesWith((directory) => ({ XDG_STATE_HOME: directory }), ["efftui", "log", "tui.log"]),
      )

      expect(lines).toEqual([expect.stringMatching(/ level=INFO fiber=#\d+ message="server started"$/)])
      expect(writes).toEqual([])
    }),
  )

  it.live("falls back to ~/.local/state when XDG_STATE_HOME is unset", () =>
    Effect.gen(function* () {
      const lines = yield* logLinesWith(
        (directory) => ({ HOME: directory }),
        [".local", "state", "efftui", "log", "tui.log"],
      )

      expect(lines).toEqual([expect.stringMatching(/ message="server started"$/)])
    }),
  )

  it.live("when the log file cannot be created, logs are dropped instead of written to the terminal", () =>
    Effect.gen(function* () {
      const { result, writes } = yield* terminalWritesDuring(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const directory = yield* fs.makeTempDirectoryScoped()
          const regularFile = path.join(directory, "state")

          yield* fs.writeFileString(regularFile, "")
          yield* logServerStarted({ XDG_STATE_HOME: regularFile })

          return "logged"
        }).pipe(Effect.scoped),
      )

      expect(result).toBe("logged")
      expect(writes).toEqual([])
    }),
  )

  it.live(
    "a service that logs while it is built, and from a fiber it forks then, logs to the file and not the terminal",
    () =>
      Effect.gen(function* () {
        const { result: lines, writes } = yield* terminalWritesDuring(
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            const directory = yield* fs.makeTempDirectoryScoped()

            yield* Layer.build(
              serviceLoggingWhileBuilt.pipe(withStateFileLogs, withEnvironment({ XDG_STATE_HOME: directory })),
            ).pipe(Effect.scoped)

            const contents = yield* fs.readFileString(path.join(directory, "efftui", "log", "tui.log"))

            return contents.trim().split("\n")
          }).pipe(Effect.scoped),
        )

        expect(lines).toEqual([
          expect.stringMatching(/ message="collector starting"$/),
          expect.stringMatching(/ message="collector running"$/),
        ])
        expect(writes).toEqual([])
      }),
  )
})
