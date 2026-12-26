import * as Array from "effect/Array"
import * as Cause from "effect/Cause"
import * as Config from "effect/Config"
import * as Context from "effect/Context"
import * as Duration from "effect/Duration"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Function from "effect/Function"
import * as Layer from "effect/Layer"
import * as Option from "effect/Option"
import * as Path from "effect/Path"
import * as Schema from "effect/Schema"
import * as Stream from "effect/Stream"
import * as String from "effect/String"

import { BunFileSystem, BunPath } from "@effect/platform-bun"

import { builtInThemes, OmarchyThemeId } from "./catalog.ts"
import { OmarchyColorsNotParsed } from "./error.ts"
import { fromOmarchyColors, OmarchyColors } from "./omarchy.ts"
import type { Theme } from "./palette.ts"

export type OmarchyCurrent = {
  readonly title: string
  readonly palette: Theme
}

const isOmarchyThemeId = Schema.is(OmarchyThemeId)

const decodeColors = Schema.decodeUnknownEffect(OmarchyColors)

const settleTime = Duration.millis(200)

const titleOf = (name: string) => Function.pipe(name, String.split("-"), Array.map(String.capitalize), Array.join(" "))

const parseToml = (file: string, text: string) =>
  Effect.try({ try: () => Bun.TOML.parse(text), catch: (cause) => OmarchyColorsNotParsed.make({ file, cause }) })

const orNoneLogged =
  (file: string) =>
  <A, E>(read: Effect.Effect<Option.Option<A>, E>) =>
    read.pipe(
      Effect.catch((error) =>
        Effect.logWarning(
          "Could not load the Omarchy theme. Check that the file is readable and valid.",
          Cause.fail(error),
        ).pipe(Effect.annotateLogs({ "theme.file": file }), Effect.as(Option.none<A>())),
      ),
    )

const following = (fs: FileSystem.FileSystem, path: Path.Path, directory: string) => {
  const nameFile = path.join(directory, "theme.name")
  const colorsFile = path.join(directory, "theme", "colors.toml")

  const contents = (file: string) =>
    fs.readFileString(file).pipe(
      Effect.asSome,
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeedNone),
    )

  const custom = Effect.fn("OmarchyTheme.custom")(function* (name: string) {
    const maybeText = yield* contents(colorsFile)

    if (Option.isNone(maybeText)) {
      return Option.none<OmarchyCurrent>()
    }

    const colors = yield* parseToml(colorsFile, maybeText.value).pipe(Effect.flatMap(decodeColors))

    return Option.some({ title: titleOf(name), palette: fromOmarchyColors(colors) })
  }, orNoneLogged(colorsFile))

  const themeNamed = (name: string): Effect.Effect<Option.Option<OmarchyCurrent>> =>
    isOmarchyThemeId(name) ? Effect.succeedSome(builtInThemes[name]) : custom(name)

  const read = Effect.gen(function* () {
    const maybeName = yield* contents(nameFile).pipe(orNoneLogged(nameFile))

    return yield* Option.match(maybeName, {
      onNone: () => Effect.succeedNone,
      onSome: (themeName) => themeNamed(String.trim(themeName)),
    })
  }).pipe(Effect.withSpan("OmarchyTheme.read"))

  const settledChanges = fs.watch(directory).pipe(
    Stream.catchReason("PlatformError", "NotFound", () => Stream.empty),
    Stream.catch((error) =>
      Stream.fromEffectDrain(
        Effect.logWarning(
          "Could not watch Omarchy theme changes; automatic theme updates have stopped. Check access to the directory and restart efftui.",
          Cause.fail(error),
        ).pipe(Effect.annotateLogs({ "theme.directory": directory })),
      ),
    ),
    Stream.debounce(settleTime),
  )

  return Stream.merge(settledChanges, Stream.succeed("started")).pipe(
    Stream.mapEffect(() => read),
    Stream.changes,
  )
}

/**
 * The theme Omarchy currently shows, from `$HOME/.local/state/omarchy/current`, where `omarchy-theme-set` puts it.
 *
 * `current` gives the theme now, then again each time Omarchy switches theme, once the files settle. A theme Omarchy
 * ships takes the built-in palette and title of the same id. Any other theme takes its palette from its `colors.toml`
 * and its title from its name, as `omarchy-theme-current` shows it. With no Omarchy, or no `HOME`, it is none, once. A
 * file that cannot be read or parsed is logged as a warning and gives none. If watching the directory fails for any
 * other reason than its absence, that is logged as a warning and the theme stays as last given.
 */
export class OmarchyTheme extends Context.Service<
  OmarchyTheme,
  {
    readonly current: Stream.Stream<Option.Option<OmarchyCurrent>>
  }
>()("@markvella/efftui/theme/OmarchyTheme") {}

export const omarchyThemeLayer = Layer.effect(
  OmarchyTheme,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path

    const maybeDirectory = yield* Config.String("HOME").pipe(
      Config.map((home) => path.join(home, ".local", "state", "omarchy", "current")),
      Config.option,
      Effect.orDie,
    )

    return OmarchyTheme.of({
      current: Option.match(maybeDirectory, {
        onNone: () => Stream.succeed(Option.none()),
        onSome: (directory) => following(fs, path, directory),
      }),
    })
  }),
).pipe(Layer.provide([BunFileSystem.layer, BunPath.layer]))
