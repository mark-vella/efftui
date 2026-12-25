import { describe, expect } from "bun:test"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import type * as PlatformError from "effect/PlatformError"

import { BunServices } from "@effect/platform-bun"
import { jsonLiteral } from "@efftui/debugger/json-literal.ts"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { withLogLines } from "@efftui/testing/log-lines.ts"

import { AppConfig, DefaultSettings, appConfigLayer, sessionConfigFromAppConfigLayer } from "./AppConfig.ts"
import { SessionConfig } from "./SessionConfig.ts"

type ConfigHome = {
  readonly environment: (directory: string) => Record<string, string>
  readonly configDirectory: ReadonlyArray<string>
}

const xdgConfigHome: ConfigHome = {
  environment: (directory) => ({ XDG_CONFIG_HOME: directory }),
  configDirectory: ["efftui"],
}

const homeOnly: ConfigHome = {
  environment: (directory) => ({ HOME: directory }),
  configDirectory: [".config", "efftui"],
}

type ConfigFileSetup = (file: string) => Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem>

const noConfigFile: ConfigFileSetup = () => Effect.void

const configFile =
  (contents: string): ConfigFileSetup =>
  (file) =>
    FileSystem.FileSystem.use((fs) => fs.writeFileString(file, contents))

const directoryAsConfigFile: ConfigFileSetup = (file) => FileSystem.FileSystem.use((fs) => fs.makeDirectory(file))

const it = testEffect(BunServices.layer)

const loadConfig = Effect.fnUntraced(function* (setUpConfigFile: ConfigFileSetup, home: ConfigHome = xdgConfigHome) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const directory = yield* fs.makeTempDirectoryScoped()
  const configDirectory = path.join(directory, ...home.configDirectory)
  const file = path.join(configDirectory, "config.json")

  yield* fs.makeDirectory(configDirectory, { recursive: true })
  yield* setUpConfigFile(file)

  const environment = ConfigProvider.layer(ConfigProvider.fromUnknown(home.environment(directory)))

  const { result: config, lines } = yield* withLogLines(
    AppConfig.pipe(Effect.service, Effect.provide(appConfigLayer.pipe(Layer.provideMerge(environment)))),
  )

  return { config, lines, file }
})

const issueOf = (config: AppConfig["Service"]) =>
  Option.map(config.problem, (ignored) => ({ file: ignored.file, issue: ignored.issue }))

describe("AppConfig", () => {
  it.live("with no config file the settings are the defaults and nothing is logged", () =>
    Effect.gen(function* () {
      const { config, lines } = yield* loadConfig(noConfigFile)

      expect(config.settings).toEqual({
        keybinds: {},
        server: { host: "127.0.0.1", port: 34_437, apiIdleTimeout: 120, cors: [] },
        metrics: { pollInterval: 500 },
        debugger: { agentIdleTimeout: 180 },
        theme: "tokyo-night",
        debug: { spanStackIgnoreList: [] },
        editor: Option.none(),
      })
      expect(config.problem).toEqual(Option.none())
      expect(lines).toEqual([])
    }),
  )

  it.live("reads $XDG_CONFIG_HOME/efftui/config.json", () =>
    Effect.gen(function* () {
      const { config } = yield* loadConfig(
        configFile(
          jsonLiteral({
            keybinds: { leader: "ctrl+a", pane_next: ["n", "tab"] },
            server: { host: "0.0.0.0", port: 4000, apiIdleTimeout: 30, cors: ["http://192.168.1.10:3001"] },
            metrics: { pollInterval: 2000 },
            theme: "github-light",
            debug: { spanStackIgnoreList: ["fixture.in*", "*.unused"] },
            editor: "code -g {file}:{line}:{column}",
          }),
        ),
      )

      expect(config.settings).toEqual({
        keybinds: { leader: "ctrl+a", pane_next: ["n", "tab"] },
        server: { host: "0.0.0.0", port: 4000, apiIdleTimeout: 30, cors: ["http://192.168.1.10:3001"] },
        metrics: { pollInterval: 2000 },
        debugger: { agentIdleTimeout: 180 },
        theme: "github-light",
        debug: { spanStackIgnoreList: ["fixture.in*", "*.unused"] },
        editor: Option.some("code -g {file}:{line}:{column}"),
      })
      expect(config.problem).toEqual(Option.none())
    }),
  )

  it.live("falls back to ~/.config/efftui/config.json when XDG_CONFIG_HOME is unset", () =>
    Effect.gen(function* () {
      const { config } = yield* loadConfig(configFile(`{ "server": { "port": 4000 } }`), homeOnly)

      expect(config.settings.server).toEqual({ host: "127.0.0.1", port: 4000, apiIdleTimeout: 120, cors: [] })
    }),
  )

  it.live("keys left out of the file keep their defaults", () =>
    Effect.gen(function* () {
      const { config } = yield* loadConfig(configFile(`{ "metrics": {} }`))

      expect(config.settings).toEqual(DefaultSettings)
    }),
  )

  it.live(
    "an unknown key ignores the whole file, names the key as the problem, and logs a warning with the file and the issue",
    () =>
      Effect.gen(function* () {
        const { config, lines, file } = yield* loadConfig(
          configFile(`{ "server": { "port": 4000 }, "keybinds": { "pane_nexx": "n" } }`),
        )

        expect(config.settings).toEqual(DefaultSettings)
        expect(issueOf(config)).toEqual(
          Option.some({ file, issue: 'Expected no excess property at ["keybinds"]["pane_nexx"]' }),
        )
        expect(lines).toHaveLength(1)
        expect(lines[0]).toStartWith(
          `level=WARN message="Config file ignored, using the defaults" cause="AppConfig.ConfigFileIgnored: Could not load ${file}; using the default settings. ` +
            String.raw`Expected no excess property at [\"keybinds\"][\"pane_nexx\"]. Check the file and restart efftui after correcting it.\n`,
        )
      }),
  )

  it.live("the session's settings are the TUI's, so a file the TUI ignores leaves the session on the defaults", () =>
    Effect.gen(function* () {
      const { config } = yield* loadConfig(
        configFile(`{ "server": { "port": 4000 }, "keybinds": { "pane_nexx": "n" } }`),
      )

      const session = yield* Effect.service(SessionConfig).pipe(
        Effect.provide(sessionConfigFromAppConfigLayer.pipe(Layer.provide(Layer.succeed(AppConfig, config)))),
      )

      expect({ settings: session.settings, issue: Option.map(session.problem, ({ issue }) => issue) }).toEqual({
        settings: {
          server: { host: "127.0.0.1", port: 34_437, apiIdleTimeout: 120, cors: [] },
          metrics: { pollInterval: 500 },
          debugger: { agentIdleTimeout: 180 },
        },
        issue: Option.some('Expected no excess property at ["keybinds"]["pane_nexx"]'),
      })
    }),
  )

  it.live("a leader of more than one key is a problem that asks for exactly one key", () =>
    Effect.gen(function* () {
      const { config } = yield* loadConfig(configFile(`{ "keybinds": { "leader": ["ctrl+x", "space"] } }`))

      expect(Option.map(issueOf(config), ({ issue }) => issue)).toEqual(
        Option.some('Expected exactly one key for the leader, such as "ctrl+x" or "space" at ["keybinds"]["leader"]'),
      )
    }),
  )

  for (const [binding, contents, issue] of [
    [
      "an unfinished leader key",
      `{ "keybinds": { "leader": "ctrl+" } }`,
      'Expected exactly one key for the leader, such as "ctrl+x" or "space" at ["keybinds"]["leader"]',
    ],
    [
      "a command key the keymap cannot parse",
      `{ "keybinds": { "pane_next": "ctrl+" } }`,
      'Use a key or key sequence, such as "ctrl+x", "tab" or "<leader>pm" at ["keybinds"]["pane_next"]',
    ],
  ] as const) {
    it.live(`${binding} ignores the whole file and names the binding as the problem`, () =>
      Effect.gen(function* () {
        const { config } = yield* loadConfig(configFile(contents))

        expect(config.settings).toEqual(DefaultSettings)
        expect(Option.map(issueOf(config), (ignored) => ignored.issue)).toEqual(Option.some(issue))
      }),
    )
  }

  it.live(
    'a theme the catalog does not have, such as the retired "dark", is a problem and the default theme applies',
    () =>
      Effect.gen(function* () {
        const { config } = yield* loadConfig(configFile(`{ "theme": "dark" }`))

        expect(config.settings.theme).toBe("tokyo-night")
        expect(Option.map(issueOf(config), ({ issue }) => issue)).toEqual(
          Option.some(
            'Expected "catppuccin" | "catppuccin-latte" | "ethereal" | "everforest" | "flexoki-light" | "github-dark" | ' +
              '"github-light" | "gruvbox" | "hackerman" | "jetbrains-darcula" | "kanagawa" | "last-horizon" | "lumon" | ' +
              '"lupine" | "matte-black" | "miasma" | "nord" | "opencode" | "osaka-jade" | "retro-82" | "ristretto" | ' +
              '"rose-pine" | "solitude" | "tokyo-night" | "vantablack" | "vscode-dark-plus" | "white" | "omarchy" at ["theme"]',
          ),
        )
      }),
  )

  it.live('"omarchy" is a theme, the one Omarchy currently shows', () =>
    Effect.gen(function* () {
      const { config } = yield* loadConfig(configFile(`{ "theme": "omarchy" }`))

      expect(config.settings.theme).toBe("omarchy")
      expect(issueOf(config)).toEqual(Option.none())
    }),
  )

  it.live("a poll interval that is not one of the pane's steps is a problem listing the steps", () =>
    Effect.gen(function* () {
      const { config } = yield* loadConfig(configFile(`{ "metrics": { "pollInterval": 300 } }`))

      expect(Option.map(issueOf(config), ({ issue }) => issue)).toEqual(
        Option.some('Expected 250 | 500 | 1000 | 2000 | 5000 at ["metrics"]["pollInterval"]'),
      )
    }),
  )

  it.live("an editor command without a {file} placeholder is a problem showing the expected form", () =>
    Effect.gen(function* () {
      const { config } = yield* loadConfig(configFile(`{ "editor": "code -g" }`))

      expect(config.settings).toEqual(DefaultSettings)
      expect(Option.map(issueOf(config), ({ issue }) => issue)).toEqual(
        Option.some(
          'Expected a command with a {file} placeholder, such as "code -g {file}:{line}:{column}" at ["editor"]',
        ),
      )
    }),
  )

  it.live("a file that is not JSON is a problem, and the defaults apply", () =>
    Effect.gen(function* () {
      const { config, file } = yield* loadConfig(configFile(`{ "theme": "github-light", }`))

      expect(config.settings).toEqual(DefaultSettings)
      expect(issueOf(config)).toEqual(Option.some({ file, issue: "Expected a valid JSON string" }))
    }),
  )

  it.live(
    "a config.json that cannot be read is a problem naming the read failure, and the log keeps the OS error",
    () =>
      Effect.gen(function* () {
        const { config, lines, file } = yield* loadConfig(directoryAsConfigFile)

        expect(config.settings).toEqual(DefaultSettings)
        expect(issueOf(config)).toEqual(Option.some({ file, issue: `BadResource: FileSystem.readFile (${file})` }))
        expect(lines).toHaveLength(1)
        expect(lines[0]).toStartWith('level=WARN message="Config file ignored, using the defaults" ')
        expect(lines[0]).toContain("[cause]: Error: EISDIR: illegal operation on a directory, read")
      }),
  )

  it.effect(
    "with neither XDG_CONFIG_HOME nor HOME set there is no config file, so the defaults apply without a problem",
    () =>
      Effect.gen(function* () {
        const config = yield* Effect.service(AppConfig).pipe(
          Effect.provide(appConfigLayer.pipe(Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromUnknown({}))))),
        )

        expect(config.settings).toEqual(DefaultSettings)
        expect(config.problem).toEqual(Option.none())
      }),
  )
})
