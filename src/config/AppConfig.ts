import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as String from "effect/String"

import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { KeybindOverrides } from "@efftui/keymap/keybind.ts"
import { defaultThemeId, ThemeId } from "@efftui/theme/catalog.ts"

import * as SessionConfig from "./SessionConfig.ts"
import { readConfigFile } from "./config-file.ts"
import type { Configured } from "./config-file.ts"

const EditorCommand = Schema.NonEmptyString.check(
  Schema.makeFilter(String.includes("{file}"), {
    message: 'Expected a command with a {file} placeholder, such as "code -g {file}:{line}:{column}"',
  }),
).annotate({ description: "The command that opens a source location; {line} and {column} are optional" })

const tuiSettings = {
  keybinds: KeybindOverrides.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  theme: ThemeId.pipe(Schema.withDecodingDefaultKey(Effect.succeed(defaultThemeId))),
  debug: Schema.Struct({
    spanStackIgnoreList: Schema.Array(Schema.NonEmptyString)
      .annotate({ description: "Glob patterns for span names the Span Stack folds into one row" })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  editor: EditorCommand.pipe(Schema.OptionFromOptionalKey),
} satisfies { readonly [Key in SessionConfig.TuiKey]: Schema.Top }

export type Settings = typeof Settings.Type

/** The config file's contents. Every key is optional and takes its default when absent. */
export const Settings = Schema.Struct({ ...SessionConfig.SessionConfigFile.fields, ...tuiSettings })

export const DefaultSettings: Settings = Function.pipe({}, Schema.decodeResult(Settings), Result.getOrThrow)

/**
 * The settings from `$XDG_CONFIG_HOME/efftui/config.json` (`~/.config` when unset), decoded once when the layer is
 * built, as `readConfigFile` describes.
 */
export class AppConfig extends Context.Service<AppConfig, Configured<Settings>>()(
  "@markvella/efftui/config/AppConfig",
) {}

export const appConfigLayer = Layer.effect(
  AppConfig,
  readConfigFile(Settings, DefaultSettings).pipe(Effect.map(AppConfig.of)),
).pipe(Layer.provide([BunFileSystem.layer, BunPath.layer]))

/** The session's settings as the TUI read them, so a file the TUI ignores leaves the session on the defaults too. */
export const sessionConfigFromAppConfigLayer = Layer.effect(
  SessionConfig.SessionConfig,
  AppConfig.useSync(SessionConfig.SessionConfig.from),
)
