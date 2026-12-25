import * as Array from "effect/Array"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as FileSystem from "effect/FileSystem"
import * as Layer from "effect/Layer"
import * as Path from "effect/Path"
import type * as PlatformError from "effect/PlatformError"
import * as String from "effect/String"
import * as ChildProcess from "effect/process/ChildProcess"
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner"

import { BuiltInThemeId } from "@efftui/theme/catalog.ts"

import { Chromium } from "./Chromium.ts"
import { openStage } from "./Stage.ts"
import { CommandFailed } from "./error.ts"
import type { BrowserFailed, SceneTimedOut, ThemeNotShown } from "./error.ts"
import { concatList, framePage } from "./frame-page.ts"
import { run } from "./process.ts"
import { heroTour, themeScene, themeStill } from "./scenes.ts"
import type { Shot } from "./scenes.ts"
import { wordmarkPalettes, wordmarkSvg } from "./wordmark.ts"

const width = 112

const height = 30

const gifWidth = 1280

const capabilities = [ChildProcessSpawner.ChildProcessSpawner, FileSystem.FileSystem, Path.Path] as const

type Capabilities = Context.Service.Identifier<(typeof capabilities)[number]>

const framePng = (index: number) => `frame-${String.padStart(4, "0")(`${index}`)}.png`

const make = Effect.fnUntraced(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const chromium = yield* Chromium

  const services = yield* Effect.context<Capabilities>().pipe(Effect.map(Context.pick(...capabilities)))

  const assets = path.join(root, "docs", "assets")

  const wordmark = Effect.gen(function* () {
    yield* fs.makeDirectory(assets, { recursive: true })

    return yield* Effect.forEach(
      [
        ["wordmark-dark.svg", wordmarkPalettes.dark],
        ["wordmark-light.svg", wordmarkPalettes.light],
      ] as const,
      ([name, palette]) => {
        const file = path.join(assets, name)

        return fs.writeFileString(file, wordmarkSvg(palette)).pipe(Effect.as(file))
      },
      { concurrency: 1 },
    )
  }).pipe(Effect.withSpan("Readme.wordmark"))

  const recordHero = (port: number) =>
    openStage({ root, width, height, port, theme: "catppuccin" }).pipe(Effect.flatMap(heroTour), Effect.scoped)

  const shoot = Effect.fn("Readme.shoot")(function* (shots: ReadonlyArray<Shot>, work: string) {
    const page = yield* chromium.open

    return yield* Effect.forEach(
      shots,
      (shot, index) =>
        Effect.gen(function* () {
          const png = path.join(work, framePng(index))
          const bytes = yield* page.screenshot(framePage(shot.frame))

          yield* fs.writeFile(png, bytes)

          return { png, millis: shot.millis }
        }),
      { concurrency: 1 },
    )
  }, Effect.scoped)

  const hero = Effect.fn("Readme.hero")(
    function* (port: number) {
      const work = yield* fs.makeTempDirectoryScoped({ prefix: "efftui-hero-" })
      const shots = yield* recordHero(port)
      const frames = yield* shoot(shots, work)

      if (!Array.isReadonlyArrayNonEmpty(frames)) {
        return yield* CommandFailed.make({ command: "readme hero", detail: "the tour captured no frames" })
      }

      const list = path.join(work, "frames.txt")
      const video = path.join(work, "hero.mp4")
      const gif = path.join(assets, "hero.gif")

      yield* fs.writeFileString(list, concatList(frames))
      yield* fs.makeDirectory(assets, { recursive: true })

      yield* run(
        ChildProcess.make(
          "ffmpeg",
          [
            "-y",
            "-loglevel",
            "error",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            list,
            "-vf",
            "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv444p",
            "-r",
            "30",
            "-c:v",
            "libx264",
            "-crf",
            "12",
            video,
          ],
          { forceKillAfter: "5 seconds" },
        ),
        "ffmpeg video",
      )

      yield* run(
        ChildProcess.make(
          "ffmpeg",
          [
            "-y",
            "-loglevel",
            "error",
            "-i",
            video,
            "-vf",
            `fps=10,scale=${gifWidth}:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=full[p];[b][p]paletteuse=dither=none`,
            gif,
          ],
          { forceKillAfter: "5 seconds" },
        ),
        "ffmpeg gif",
      )

      return gif
    },
    Effect.scoped,
    Effect.provideContext(services),
  )

  const themes = Effect.fn("Readme.themes")(
    function* (port: number) {
      const directory = path.join(assets, "themes")
      const work = yield* fs.makeTempDirectoryScoped({ prefix: "efftui-themes-" })
      const stage = yield* openStage({ root, width, height, port, theme: "catppuccin" })

      yield* fs.makeDirectory(directory, { recursive: true })
      const scene = yield* themeScene(stage)
      const page = yield* chromium.open

      return yield* Effect.forEach(
        BuiltInThemeId.literals,
        (theme) =>
          Effect.gen(function* () {
            const frame = yield* themeStill(stage, scene, theme)
            const bytes = yield* page.screenshot(framePage(frame))
            const shot = path.join(work, `${theme}.png`)
            const still = path.join(directory, `${theme}.png`)

            yield* fs.writeFile(shot, bytes)
            yield* run(
              ChildProcess.make("magick", [shot, "-dither", "None", "-colors", "256", `PNG8:${still}`], {
                forceKillAfter: "5 seconds",
              }),
              "magick",
            )

            return still
          }),
        { concurrency: 1 },
      )
    },
    Effect.scoped,
    Effect.provideContext(services),
  )

  return Readme.of({ wordmark, hero, themes })
})

type Failure = BrowserFailed | CommandFailed | SceneTimedOut | PlatformError.PlatformError

/** Draws the README's images into `docs/assets` from the real app. */
export class Readme extends Context.Service<
  Readme,
  {
    /** Writes the wordmark for dark and for light page backgrounds, returning the files. */
    readonly wordmark: Effect.Effect<ReadonlyArray<string>, PlatformError.PlatformError>
    /** Records the hero tour, with the app's DevTools server on `port`, into a GIF, returning the file. */
    readonly hero: (port: number) => Effect.Effect<string, Failure>
    /** Draws one still of the same Tracer scene in every built-in theme, returning the files. */
    readonly themes: (port: number) => Effect.Effect<ReadonlyArray<string>, Failure | ThemeNotShown>
  }
>()("@markvella/efftui/readme/Readme") {}

/** The README images of the checkout at `root`. Requires Chromium and the Bun platform services. */
export const readmeLayer = (root: string) => Layer.effect(Readme, make(root))
