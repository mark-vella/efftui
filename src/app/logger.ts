import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Path from "effect/Path"

import { BunFileSystem, BunPath } from "@effect/platform-bun"

import { stateDirectory } from "./state-directory.ts"

/** How the app renders a log line: logfmt. */
export const appLogFormat = Logger.formatLogFmt

export const tuiLogFile = (path: Path.Path) =>
  stateDirectory(path, "log").pipe(Config.map((directory) => path.join(directory, "tui.log")))

const stateFileLogger = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = yield* tuiLogFile(path)

  yield* fs.makeDirectory(path.dirname(file), { recursive: true })

  return yield* Logger.toFile(appLogFormat, file)
})

const logToStateFile = Logger.layer([stateFileLogger, Logger.tracerLogger]).pipe(
  Layer.catchCause(() => Logger.layer([Logger.tracerLogger])),
  Layer.provide([BunFileSystem.layer, BunPath.layer]),
)

/**
 * Builds `services` with their logs written to `$XDG_STATE_HOME/efftui/log/tui.log` (`~/.local/state` when
 * unset) instead of the terminal, so logs never draw over the TUI, including logs from service construction and from
 * fibers forked while building. Log lines still become events on the current span. When that file cannot be opened,
 * logs are dropped instead.
 */
export const withStateFileLogs = <A, E, R>(services: Layer.Layer<A, E, R>) =>
  services.pipe(Layer.provideMerge(logToStateFile))
