import * as Cause from "effect/Cause"
import type * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { stateDirectory } from "@efftui/app/state-directory.ts"
import { AppConfig } from "@efftui/config/AppConfig.ts"

import { ThemeId } from "./catalog.ts"
import { ThemeNotSaved } from "./error.ts"

const StateFile = Schema.fromJsonString(Schema.Struct({ theme: ThemeId }))

const decodeStateFile = Schema.decodeEffect(StateFile)

const encodeStateFile = Schema.encodeEffect(StateFile)

const cannotSave = (cause: Config.ConfigError) => (_theme: ThemeId) =>
  Effect.fail(
    new ThemeNotSaved({
      reason: "neither XDG_STATE_HOME nor HOME is set. Set one before starting efftui to save theme choices",
      cause,
    }),
  ).pipe(Effect.withSpan("ThemeState.save"))

/**
 * The theme chosen in an earlier run, kept in `$XDG_STATE_HOME/efftui/state.json` (under `~/.local/state` when
 * unset) as `{"theme":"<id>"}`.
 *
 * - `initial`: the saved theme, read once when the layer is built. With no state directory or no file, the config
 *   file's theme. A file that cannot be read or decoded, including a theme this version does not know, is logged as a
 *   warning and the config file's theme is used.
 * - `save`: writes the file, creating its directory. Saving the same theme again leaves the same file.
 */
export class ThemeState extends Context.Service<
  ThemeState,
  {
    readonly initial: ThemeId
    readonly save: (theme: ThemeId) => Effect.Effect<void, ThemeNotSaved>
  }
>()("efftui/theme/ThemeState") {
  static readonly layer = Layer.effect(
    ThemeState,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const configured = yield* AppConfig.useSync(({ settings }) => settings.theme)
      const stateFile = yield* Effect.result(stateDirectory(path, "state.json"))

      const savedIn = Effect.fn("ThemeState.savedIn")(
        function* (file: string) {
          const { theme } = yield* fs.readFileString(file).pipe(Effect.flatMap(decodeStateFile))

          return theme
        },
        (read, file) =>
          read.pipe(
            Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(configured)),
            Effect.catch((error) =>
              Effect.logWarning(
                `Could not load the saved theme from ${file}; using the configured theme. Check that the file is readable and contains a supported theme ID.`,
                Cause.fail(error),
              ).pipe(Effect.as(configured)),
            ),
          ),
      )

      const saveIn = (file: string) =>
        Effect.fn("ThemeState.save")(
          function* (theme: ThemeId) {
            const json = yield* encodeStateFile({ theme })

            yield* fs.makeDirectory(path.dirname(file), { recursive: true })
            yield* fs.writeFileString(file, json)
          },
          Effect.mapError(
            (cause) =>
              new ThemeNotSaved({
                reason: `could not write ${file}. Check file and directory access.`,
                cause,
              }),
          ),
        )

      const initial = yield* Result.match(stateFile, {
        onFailure: () => Effect.succeed(configured),
        onSuccess: savedIn,
      })

      return ThemeState.of({ initial, save: Result.match(stateFile, { onFailure: cannotSave, onSuccess: saveIn }) })
    }),
  ).pipe(Layer.provide([BunFileSystem.layer, BunPath.layer]))
}
