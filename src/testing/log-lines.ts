import { Cause, Effect, Logger, pipe, Schema, String } from "effect"
import { TestConsole } from "effect/testing"

import { appLogFormat } from "@efftui/app/logger.ts"

const withoutTimestampAndFiber = Logger.map(appLogFormat, (line) =>
  pipe(line, String.replace(/^timestamp=\S+ /, ""), String.replace(/ fiber=#\d+/, ""))
)

const decodeLines = Schema.decodeUnknownEffect(Schema.Array(Schema.String))

/** Runs `effect` and returns its result with the lines it logged, in the app's log format minus timestamp and fiber. */
export const withLogLines = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.all({ result: effect, lines: TestConsole.logLines.pipe(Effect.flatMap(decodeLines), Effect.orDie) }).pipe(
    Effect.provide(Logger.layer([Logger.withConsoleLog(withoutTimestampAndFiber)])),
    Effect.provide(TestConsole.layer)
  )

/** The log line for `error` logged at ERROR, rendered by the app's log format. */
export const renderedError = (error: Error) =>
  Effect.runPromise(
    withLogLines(Effect.logError("failed", Cause.fail(error))).pipe(Effect.map(({ lines }) => lines.join("\n")))
  )
