import { expect } from "bun:test"
import * as ConfigProvider from "effect/ConfigProvider"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as PlatformError from "effect/PlatformError"
import * as Queue from "effect/Queue"
import * as Stream from "effect/Stream"
import * as String from "effect/String"

import { BunServices } from "@effect/platform-bun"
import { testEffect } from "@efftui/testing/effect-test.ts"
import { withLogLines } from "@efftui/testing/log-lines.ts"

import * as OmarchyTheme from "./OmarchyTheme.ts"
import { builtInThemes } from "./catalog.ts"

const midnightColors = String.stripMargin(`
|# A theme of the user's own, as \`omarchy theme install\` leaves it.
|background = "#1A1B26"
|foreground = "#c0caf5"
|color8 = "#414868"
|red = "#f7768e"
|green = "#9ece6a"
|yellow = "#e0af68"
|blue = "#7aa2f7"
|cyan = "#7dcfff"
`)

const omarchyIn = (home: string) =>
  OmarchyTheme.omarchyThemeLayer.pipe(
    Layer.provideMerge(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: home }))),
  )

const currentDirectory = (home: string) => `${home}/.local/state/omarchy/current`

const it = testEffect(BunServices.layer)

const tempHome = FileSystem.FileSystem.use((fs) => fs.makeTempDirectoryScoped())

const switchTo = Effect.fnUntraced(function* (home: string, theme: { readonly name: string; readonly colors: string }) {
  const fs = yield* FileSystem.FileSystem
  const current = currentDirectory(home)

  yield* fs.makeDirectory(`${current}/next-theme`, { recursive: true })
  yield* fs.writeFileString(`${current}/next-theme/colors.toml`, theme.colors)
  yield* fs.remove(`${current}/theme`, { recursive: true, force: true })
  yield* fs.rename(`${current}/next-theme`, `${current}/theme`)
  yield* fs.writeFileString(`${current}/theme.name`, `${theme.name}\n`)
})

const currentIn = (home: string) =>
  OmarchyTheme.OmarchyTheme.use((omarchy) => Stream.runHead(omarchy.current)).pipe(
    Effect.map(Option.flatten),
    Effect.provide(omarchyIn(home)),
  )

const titleOf = Option.match({ onNone: () => "none", onSome: (theme: OmarchyTheme.OmarchyCurrent) => theme.title })

const titles = OmarchyTheme.OmarchyTheme.use((omarchy) => omarchy.current.pipe(Stream.map(titleOf), Stream.runCollect))

const watcherFailed = (path: string) =>
  PlatformError.badArgument({ module: "FileSystem", method: "watch", description: `Cannot watch ${path}` })

const watchFailing = Layer.succeed(FileSystem.WatchBackend, {
  register: (path) => watcherFailed(path).pipe(Stream.fail, Option.some),
})

it.live("a theme Omarchy ships takes the built-in title and palette of the same id", () =>
  Effect.gen(function* () {
    const home = yield* tempHome

    yield* switchTo(home, { name: "kanagawa", colors: `background = "#000000"` })

    const maybeCurrent = yield* currentIn(home)

    expect(Option.map(maybeCurrent, (theme) => theme.title)).toEqual(Option.some("Kanagawa"))
    expect(Option.map(maybeCurrent, (theme): string => theme.palette.background)).toEqual(Option.some("#1f1f28"))
    expect(Option.map(maybeCurrent, (theme) => theme.palette)).toEqual(Option.some(builtInThemes.kanagawa.palette))
  }),
)

it.live("a theme of the user's own takes its palette from its colors.toml and its name title-cased", () =>
  Effect.gen(function* () {
    const home = yield* tempHome

    yield* switchTo(home, { name: "midnight-city", colors: midnightColors })

    const maybeCurrent = yield* currentIn(home)

    expect<Option.Option<{ readonly title: string; readonly palette: Record<string, string> }>>(maybeCurrent).toEqual(
      Option.some({
        title: "Midnight City",
        palette: {
          background: "#1a1b26",
          backgroundPanel: "#14141d",
          selection: "#3b3e4f",
          text: "#c0caf5",
          textMuted: "#a2a9c5",
          border: "#414868",
          borderActive: "#95b5f9",
          primary: "#95b5f9",
          accent: "#e0af68",
          info: "#95b5f9",
          success: "#9ece6a",
          warning: "#e0af68",
          error: "#f991a5",
        },
      }),
    )
  }),
)

it.live("with no Omarchy state directory there is no current theme, and nothing is logged", () =>
  Effect.gen(function* () {
    const home = yield* tempHome
    const { result, lines } = yield* withLogLines(titles.pipe(Effect.provide(omarchyIn(home))))

    expect(result).toEqual(["none"])
    expect(lines).toEqual([])
  }),
)

it.live("when watching for switches fails, the theme stays as it was and a warning names the directory", () =>
  Effect.gen(function* () {
    const home = yield* tempHome

    yield* switchTo(home, { name: "kanagawa", colors: midnightColors })

    const { result, lines } = yield* withLogLines(
      titles.pipe(Effect.provide(omarchyIn(home).pipe(Layer.provide(watchFailing)), { local: true })),
    )

    expect(result).toEqual(["Kanagawa"])
    expect(lines).toEqual([
      expect.stringMatching(
        /^level=WARN message="Could not watch Omarchy theme changes; automatic theme updates have stopped\. Check access to the directory and restart efftui\." cause=.* theme\.directory=\/.+\/current$/,
      ),
    ])
  }),
)

it.live("a colors.toml that is not TOML gives no current theme and a warning naming the file", () =>
  Effect.gen(function* () {
    const home = yield* tempHome

    yield* switchTo(home, { name: "midnight-city", colors: `background = "#1a1b26` })

    const { result, lines } = yield* withLogLines(currentIn(home))

    expect(result).toEqual(Option.none())
    expect(lines).toEqual([
      expect.stringMatching(
        /^level=WARN message="Could not load the Omarchy theme\. Check that the file is readable and valid\." cause=.* theme\.file=\/.+\/current\/theme\/colors\.toml$/,
      ),
    ])
  }),
)

it.live("a colors.toml with no blue gives no current theme and a warning naming the file", () =>
  Effect.gen(function* () {
    const home = yield* tempHome

    yield* switchTo(home, { name: "midnight-city", colors: midnightColors.replace(`blue = "#7aa2f7"`, "") })

    const { result, lines } = yield* withLogLines(currentIn(home))

    expect(result).toEqual(Option.none())
    expect(lines).toEqual([
      expect.stringMatching(
        /^level=WARN message="Could not load the Omarchy theme\. Check that the file is readable and valid\." cause=.* theme\.file=\/.+\/current\/theme\/colors\.toml$/,
      ),
    ])
  }),
)

it.live("when Omarchy switches theme while it is followed, the new theme follows", () =>
  Effect.gen(function* () {
    const home = yield* tempHome

    yield* switchTo(home, { name: "kanagawa", colors: midnightColors })

    const seen = yield* Queue.unbounded<string>()

    yield* OmarchyTheme.OmarchyTheme.use((omarchy) =>
      Stream.runForEach(omarchy.current, (maybeTheme) => Queue.offer(seen, titleOf(maybeTheme))),
    ).pipe(Effect.provide(omarchyIn(home)), Effect.forkScoped)

    const first = yield* Queue.take(seen)

    yield* switchTo(home, { name: "midnight-city", colors: midnightColors })

    const second = yield* Queue.take(seen).pipe(Effect.timeout(Duration.seconds(2)))

    yield* switchTo(home, { name: "nord", colors: midnightColors })

    const third = yield* Queue.take(seen).pipe(Effect.timeout(Duration.seconds(2)))

    expect([first, second, third]).toEqual(["Kanagawa", "Midnight City", "Nord"])
  }),
)
