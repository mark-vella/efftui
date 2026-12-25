import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import * as Struct from "effect/Struct"

import { BunFileSystem, BunPath } from "@effect/platform-bun"

import { Port } from "./Port.ts"
import { readConfigFile } from "./config-file.ts"
import type { Configured } from "./config-file.ts"
import {
  DefaultAgentIdleTimeoutSeconds,
  DefaultServerHost,
  DefaultServerPort,
  DefaultPollIntervalMillis,
  PollIntervalMillis,
} from "./defaults.ts"

const DefaultApiIdleTimeoutSeconds = 120

const Seconds = Schema.Int.check(Schema.isGreaterThan(0))

export const SessionSettings = Schema.Struct({
  server: Schema.Struct({
    host: Schema.NonEmptyString.pipe(Schema.withDecodingDefaultKey(Effect.succeed(DefaultServerHost))),
    port: Port.pipe(Schema.withDecodingDefaultKey(Effect.succeed(DefaultServerPort))),
    apiIdleTimeout: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 }))
      .annotate({ description: "Seconds the session API keeps an idle connection open; 0 never closes it" })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DefaultApiIdleTimeoutSeconds))),
    cors: Schema.Array(Schema.NonEmptyString)
      .annotate({ description: "Browser origins the session API accepts besides loopback ones" })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  metrics: Schema.Struct({
    pollInterval: PollIntervalMillis.annotate({ description: "Milliseconds between metrics requests" }).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(DefaultPollIntervalMillis)),
    ),
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
  debugger: Schema.Struct({
    agentIdleTimeout: Seconds.annotate({
      description: "Seconds an agent may hold the debugger without a request before it is detached",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(DefaultAgentIdleTimeoutSeconds))),
  }).pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
})

export type SessionSettings = typeof SessionSettings.Type

const tuiOnly = Schema.optionalKey(Schema.Unknown)

export const SessionConfigFile = Schema.Struct({
  keybinds: tuiOnly,
  ...SessionSettings.fields,
  theme: tuiOnly,
  debug: tuiOnly,
  editor: tuiOnly,
})

export type TuiKey = Exclude<keyof typeof SessionConfigFile.fields, keyof typeof SessionSettings.fields>

const DefaultSessionSettings = Function.pipe({}, Schema.decodeResult(SessionSettings), Result.getOrThrow)

/**
 * The session's settings from `$XDG_CONFIG_HOME/efftui/config.json` (`~/.config` when unset), decoded once when the
 * layer is built, as `readConfigFile` describes. The TUI's own keys are not decoded here.
 */
export class SessionConfig extends Context.Service<SessionConfig, Configured<SessionSettings>>()(
  "@markvella/efftui/config/SessionConfig",
) {
  /** The session's part of settings read with the rest of the config file, and the file's problem. */
  static readonly from = <S extends SessionSettings>({ settings, problem }: Configured<S>) =>
    SessionConfig.of({ settings: Struct.pick(settings, Struct.keys(SessionSettings.fields)), problem })
}

export const sessionConfigLayer = Layer.effect(
  SessionConfig,
  readConfigFile(SessionConfigFile, DefaultSessionSettings).pipe(Effect.map(SessionConfig.from)),
).pipe(Layer.provide([BunFileSystem.layer, BunPath.layer]))
