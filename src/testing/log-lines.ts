import * as Array from "effect/Array"
import * as Cause from "effect/Cause"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Logger from "effect/Logger"
import * as Schema from "effect/Schema"
import * as String from "effect/String"
import * as TestConsole from "effect/testing/TestConsole"

import { appLogFormat } from "@efftui/app/logger.ts"

const withoutTimestampAndFiber = Logger.map(appLogFormat, (line) =>
  Function.pipe(line, String.replace(/^timestamp=\S+ /, ""), String.replace(/ fiber=#\d+/, "")),
)

const decodeLines = Schema.decodeUnknownEffect(Schema.Array(Schema.String))

/** Runs `effect` and returns its result with the lines it logged, in the app's log format minus timestamp and fiber. */
export const withLogLines = Effect.fnUntraced(
  function* <A, E, R>(effect: Effect.Effect<A, E, R>) {
    const result = yield* effect
    const lines = yield* TestConsole.logLines.pipe(Effect.flatMap(decodeLines), Effect.orDie)

    return { result, lines }
  },
  Effect.provide([Logger.layer([Logger.withConsoleLog(withoutTimestampAndFiber)]), TestConsole.layer]),
)

/** The log line for `error` logged at ERROR, rendered by the app's log format. */
export const renderedError = (error: Error) =>
  Effect.logError("failed", Cause.fail(error)).pipe(
    withLogLines,
    Effect.map((logged) => Array.join(logged.lines, "\n")),
    Effect.runPromise,
  )
