import * as Cause from "effect/Cause"
import * as Config from "effect/Config"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import type * as PlatformError from "effect/PlatformError"
import * as Predicate from "effect/Predicate"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as String from "effect/String"

import { ConfigFileIgnored } from "./error.ts"

export type Configured<Settings> = {
  readonly settings: Settings
  readonly problem: Option.Option<ConfigFileIgnored>
}

const isNotFound = (error: PlatformError.PlatformError) => Predicate.isTagged(error.reason, "NotFound")

const ignored = (file: string) => (error: PlatformError.PlatformError | Schema.SchemaError) =>
  ConfigFileIgnored.make({
    file,
    issue: Function.pipe(error.message, String.replaceAll(/\s*\n\s*/g, " ")),
    cause: error,
  })

const configFile = Effect.gen(function* () {
  const path = yield* Path.Path

  const maybeConfigHome = yield* Config.String("XDG_CONFIG_HOME").pipe(
    Config.orElse(() => Config.String("HOME").pipe(Config.map((home) => path.join(home, ".config")))),
    Config.option,
  )

  return Option.map(maybeConfigHome, (home) => path.join(home, "efftui", "config.json"))
}).pipe(Effect.orDie)

const settingsIn = Effect.fn("ConfigFile.settingsIn")(function* <Settings>(
  file: string,
  schema: Schema.ConstraintDecoder<Settings>,
  defaults: Settings,
): Effect.fn.Return<Settings, ConfigFileIgnored, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem

  const maybeContents = yield* fs.readFileString(file).pipe(
    Effect.asSome,
    Effect.catchIf(isNotFound, () => Effect.succeedNone),
    Effect.mapError(ignored(file)),
  )

  return yield* Option.match(maybeContents, {
    onNone: () => Effect.succeed(defaults),
    onSome: (contents) =>
      Function.pipe(
        contents,
        Schema.decodeEffect(Schema.fromJsonString(schema), { onExcessProperty: "error" }),
        Effect.mapError(ignored(file)),
      ),
  })
})

/**
 * The settings `schema` decodes from `$XDG_CONFIG_HOME/efftui/config.json` (`~/.config` when unset).
 *
 * - No config file: `defaults`, and no `problem`.
 * - A file that cannot be read or decoded, including an unknown key: `defaults`, with the reason as `problem`. The
 *   failure is logged as a warning.
 */
export const readConfigFile = Effect.fnUntraced(function* <Settings>(
  schema: Schema.ConstraintDecoder<Settings>,
  defaults: Settings,
): Effect.fn.Return<Configured<Settings>, never, FileSystem.FileSystem | Path.Path> {
  const maybeFile = yield* configFile

  const read = yield* maybeFile.pipe(
    Option.match({
      onNone: () => Effect.succeed(defaults),
      onSome: (file) => settingsIn(file, schema, defaults),
    }),
    Effect.result,
  )

  if (Result.isSuccess(read)) {
    return { settings: read.success, problem: Option.none() }
  }

  yield* Effect.logWarning("Config file ignored, using the defaults", Cause.fail(read.failure))

  return { settings: defaults, problem: Option.some(read.failure) }
})
