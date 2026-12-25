import { describe, expect } from "bun:test"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Path from "effect/Path"

import { BunServices } from "@effect/platform-bun"
import { jsonLiteral } from "@efftui/debugger/json-literal.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { withLogLines } from "@efftui/testing/log-lines.ts"

import { SessionConfig, sessionConfigLayer } from "./SessionConfig.ts"
import type { SessionSettings } from "./SessionConfig.ts"

const it = testEffect(BunServices.layer)

const defaults: SessionSettings = {
  server: { host: "127.0.0.1", port: 34_437, apiIdleTimeout: 120, cors: [] },
  metrics: { pollInterval: 500 },
  debugger: { agentIdleTimeout: 180 },
}

const sessionConfigWith = Effect.fnUntraced(function* (contents: Option.Option<string>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const configHome = yield* fs.makeTempDirectoryScoped()
  const file = path.join(configHome, "efftui", "config.json")

  yield* fs.makeDirectory(path.dirname(file))
  yield* Option.match(contents, { onNone: () => Effect.void, onSome: (json) => fs.writeFileString(file, json) })

  const environment = ConfigProvider.layer(ConfigProvider.fromUnknown({ XDG_CONFIG_HOME: configHome }))

  const { result: config, lines } = yield* withLogLines(
    SessionConfig.pipe(Effect.service, Effect.provide(sessionConfigLayer.pipe(Layer.provideMerge(environment)))),
  )

  return {
    settings: config.settings,
    issue: Option.map(config.problem, ({ issue }) => issue),
    lines,
    file,
  }
})

const withFile = (contents: string) => sessionConfigWith(Option.some(contents))

describe("SessionConfig", () => {
  it.live("with no config file the settings are the defaults and nothing is logged", () =>
    Effect.gen(function* () {
      const { settings, issue, lines } = yield* sessionConfigWith(Option.none())

      expect({ settings, issue, lines }).toEqual({ settings: defaults, issue: Option.none(), lines: [] })
    }),
  )

  it.live("reads the server and metrics settings of $XDG_CONFIG_HOME/efftui/config.json", () =>
    Effect.gen(function* () {
      const { settings, issue } = yield* withFile(
        jsonLiteral({
          keybinds: { leader: "ctrl+a" },
          server: { host: "0.0.0.0", port: 4000, apiIdleTimeout: 30, cors: ["http://192.168.1.10:3001"] },
          metrics: { pollInterval: 2000 },
          theme: "github-light",
        }),
      )

      expect({ settings, issue }).toEqual({
        settings: {
          server: { host: "0.0.0.0", port: 4000, apiIdleTimeout: 30, cors: ["http://192.168.1.10:3001"] },
          metrics: { pollInterval: 2000 },
          debugger: { agentIdleTimeout: 180 },
        },
        issue: Option.none(),
      })
    }),
  )

  it.live("an invalid server value ignores the file, names the value, and logs a warning with the file", () =>
    Effect.gen(function* () {
      const { settings, issue, lines, file } = yield* withFile(`{ "server": { "host": "0.0.0.0", "port": 70000 } }`)

      expect({ settings, issue }).toEqual({
        settings: defaults,
        issue: Option.some('Expected a value between 0 and 65535 at ["server"]["port"]'),
      })
      expect(lines).toHaveLength(1)
      expect(lines[0]).toStartWith(
        `level=WARN message="Config file ignored, using the defaults" cause="AppConfig.ConfigFileIgnored: Could not load ${file}; using the default settings. `,
      )
    }),
  )

  it.live("reads how long an agent may hold the debugger idle, in seconds", () =>
    Effect.gen(function* () {
      const { settings, issue } = yield* withFile(`{ "debugger": { "agentIdleTimeout": 60 } }`)

      expect({ settings, issue }).toEqual({
        settings: { ...defaults, debugger: { agentIdleTimeout: 60 } },
        issue: Option.none(),
      })
    }),
  )

  it.live("an agent idle timeout that is not a positive whole number ignores the file", () =>
    Effect.gen(function* () {
      const { settings, issue } = yield* withFile(`{ "debugger": { "agentIdleTimeout": 0 } }`)

      expect({ settings, issue }).toEqual({
        settings: defaults,
        issue: Option.some('Expected a value greater than 0 at ["debugger"]["agentIdleTimeout"]'),
      })
    }),
  )

  for (const [mistake, contents, issue] of [
    ["a misspelled server key", `{ "server": { "prot": 4000 } }`, 'Expected no excess property at ["server"]["prot"]'],
    ["a misspelled section", `{ "sever": { "port": 4000 } }`, 'Expected no excess property at ["sever"]'],
  ] as const) {
    it.live(`${mistake} ignores the file and names the key`, () =>
      Effect.gen(function* () {
        const { settings, issue: reported } = yield* withFile(contents)

        expect({ settings, issue: reported }).toEqual({ settings: defaults, issue: Option.some(issue) })
      }),
    )
  }

  it.live("a file holding only the TUI's keys gives the defaults, even with values the TUI would reject", () =>
    Effect.gen(function* () {
      const { settings, issue } = yield* withFile(
        jsonLiteral({
          keybinds: { pane_nexx: "n" },
          theme: "dark",
          debug: { spanStackIgnoreList: [""] },
          editor: "code -g",
        }),
      )

      expect({ settings, issue }).toEqual({ settings: defaults, issue: Option.none() })
    }),
  )

  it.live("a TUI value the TUI would reject leaves the session's settings read", () =>
    Effect.gen(function* () {
      const { settings, issue } = yield* withFile(`{ "theme": "dark", "server": { "port": 4000 } }`)

      expect({ settings, issue }).toEqual({
        settings: { ...defaults, server: { host: "127.0.0.1", port: 4000, apiIdleTimeout: 120, cors: [] } },
        issue: Option.none(),
      })
    }),
  )
})
